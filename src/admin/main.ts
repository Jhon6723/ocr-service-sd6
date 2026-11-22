import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AdminModule } from './admin.module';
import {
  DEFAULT_DLQ_PEEK_LIMIT,
  DEFAULT_DLQ_REDRIVE_LIMIT,
  DlqRedrive,
} from './dlq-redrive';
import {
  DEFAULT_REEMIT_LIMIT,
  ReemitWindow,
  runReconcile,
  runReemit,
  SearchClientConfig,
} from './search-reemit';
import {
  DEFAULT_STALE_MAX_AGE_MINUTES,
  StaleJobsAdmin,
} from './stale-jobs';

const USAGE = `Usage: npm run admin -- <command> [options]

Commands:
  stale-jobs [--max-age-minutes N]              List QUEUED jobs untouched for more than N minutes (default ${DEFAULT_STALE_MAX_AGE_MINUTES}). Requires DATABASE_URL.
  list-dlq [--limit N]                          Inspect ocr.jobs.dlq messages without removing them (default limit ${DEFAULT_DLQ_PEEK_LIMIT}). Requires RABBITMQ_URL.
  redrive-dlq [--limit N]                       Move DLQ messages back through the retry queue for reprocessing (default limit ${DEFAULT_DLQ_REDRIVE_LIMIT}). Requires RABBITMQ_URL.
  reemit-search-events [--date-from ISO] [--date-to ISO] [--limit N] [--dry-run]
                                                Re-emit OcrCompleted events of SUCCEEDED jobs to the search-service HTTP mirror (backfill). Requires DATABASE_URL, SEARCH_SERVICE_URL and SEARCH_* token credentials.
  reconcile-search [--date-from ISO] [--date-to ISO] [--limit N] [--dry-run]
                                                Compare SUCCEEDED jobs against the search index by time window and re-emit the missing documents. Same requirements as reemit-search-events.`;

const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function readIsoDateOption(args: string[], name: string): string | undefined {
  const raw = readOption(args, name);

  if (raw === undefined) {
    return undefined;
  }

  if (ISO_DATE_TIME.exec(raw) === null || Number.isNaN(Date.parse(raw))) {
    throw new Error(`${name} must be a valid ISO 8601 date-time`);
  }

  return raw;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function readSearchClientConfig(): SearchClientConfig {
  const read = (name: string): string => {
    const value = process.env[name]?.trim();

    if (value === undefined || value.length === 0) {
      throw new Error(`${name} is required`);
    }

    return value;
  };

  return {
    searchServiceUrl: read('SEARCH_SERVICE_URL'),
    tokenUrl: read('SEARCH_TOKEN_URL'),
    clientId: read('SEARCH_CLIENT_ID'),
    clientSecret: read('SEARCH_CLIENT_SECRET'),
  };
}

function readReemitOptions(args: string[]): {
  window: ReemitWindow;
  limit: number;
  dryRun: boolean;
} {
  const window: ReemitWindow = {};
  const dateFrom = readIsoDateOption(args, '--date-from');
  const dateTo = readIsoDateOption(args, '--date-to');

  if (
    dateFrom !== undefined &&
    dateTo !== undefined &&
    Date.parse(dateFrom) > Date.parse(dateTo)
  ) {
    throw new Error('--date-from must be less than or equal to --date-to');
  }

  if (dateFrom !== undefined) window.dateFrom = dateFrom;
  if (dateTo !== undefined) window.dateTo = dateTo;

  return {
    window,
    limit: readPositiveIntOption(args, '--limit', DEFAULT_REEMIT_LIMIT),
    dryRun: hasFlag(args, '--dry-run'),
  };
}

function requireDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL?.trim();

  if (databaseUrl === undefined || databaseUrl.length === 0) {
    throw new Error('DATABASE_URL is required');
  }

  return databaseUrl;
}

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);

  if (index === -1) {
    return undefined;
  }

  return args[index + 1];
}

function readPositiveIntOption(
  args: string[],
  name: string,
  fallback: number,
): number {
  const raw = readOption(args, name);

  if (raw === undefined) {
    return fallback;
  }

  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a positive integer`);
  }

  const parsed = Number(raw);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function run(command: string, args: string[]): Promise<void> {
  const app = await NestFactory.createApplicationContext(AdminModule, {
    logger: false,
  });

  try {
    switch (command) {
      case 'stale-jobs': {
        const maxAgeMinutes = readPositiveIntOption(
          args,
          '--max-age-minutes',
          DEFAULT_STALE_MAX_AGE_MINUTES,
        );
        const rows = await app.get(StaleJobsAdmin).list(maxAgeMinutes);
        printJson({ count: rows.length, jobs: rows });
        break;
      }

      case 'list-dlq': {
        const limit = readPositiveIntOption(
          args,
          '--limit',
          DEFAULT_DLQ_PEEK_LIMIT,
        );
        printJson(await app.get(DlqRedrive).list(limit));
        break;
      }

      case 'redrive-dlq': {
        const limit = readPositiveIntOption(
          args,
          '--limit',
          DEFAULT_DLQ_REDRIVE_LIMIT,
        );
        printJson(await app.get(DlqRedrive).redrive(limit));
        break;
      }

      case 'reemit-search-events': {
        printJson(
          await runReemit(
            requireDatabaseUrl(),
            readSearchClientConfig(),
            readReemitOptions(args),
          ),
        );
        break;
      }

      case 'reconcile-search': {
        printJson(
          await runReconcile(
            requireDatabaseUrl(),
            readSearchClientConfig(),
            readReemitOptions(args),
          ),
        );
        break;
      }

      default:
        console.error(USAGE);
        process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}

const [, , command, ...args] = process.argv;

if (!command) {
  console.error(USAGE);
  process.exitCode = 1;
} else {
  run(command, args).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
