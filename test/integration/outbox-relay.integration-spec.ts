import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  toJobQueuedMessage,
  toOcrCompletedMessage,
} from '../../src/jobs/application/mappers/job-message.mapper';
import { OutboxRelay } from '../../src/jobs/application/services/outbox-relay';
import { OcrJob } from '../../src/jobs/domain/entities/ocr-job';
import type { JobQueuedMessage } from '../../src/jobs/domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../src/jobs/domain/messages/ocr-completed.message';
import type {
  JobPublisher,
  PublishJobQueuedOptions,
  PublishOcrCompletedOptions,
} from '../../src/jobs/domain/ports/job-publisher.port';
import { PostgresJobRepository } from '../../src/jobs/infrastructure/persistence/postgres/postgres-job.repository';
import { PostgresOutboxStore } from '../../src/jobs/infrastructure/persistence/postgres/postgres-outbox.store';
import { buildDataSourceOptions } from '../../src/shared/config/database-options';

const integrationDatabaseUrl = process.env.DATABASE_URL ?? '';
const describeIntegration =
  integrationDatabaseUrl.length === 0 ? describe.skip : describe;

const relayConfig = {
  pollIntervalMs: 60000,
  batchSize: 10,
  maxAttempts: 3,
};

interface PublishedQueued {
  message: JobQueuedMessage;
  options: PublishJobQueuedOptions;
}

interface PublishedCompleted {
  message: OcrCompletedMessage;
  options: PublishOcrCompletedOptions;
}

class RecordingPublisher implements JobPublisher {
  readonly attempted: string[] = [];
  readonly queued: PublishedQueued[] = [];
  readonly completed: PublishedCompleted[] = [];
  failQueued = false;
  onQueued?: () => Promise<void>;

  async publishJobQueued(
    message: JobQueuedMessage,
    options: PublishJobQueuedOptions,
  ): Promise<void> {
    this.attempted.push(options.messageId);
    await this.onQueued?.();

    if (this.failQueued) {
      throw new Error('broker unavailable');
    }

    this.queued.push({ message, options });
  }

  async publishOcrCompleted(
    message: OcrCompletedMessage,
    options: PublishOcrCompletedOptions,
  ): Promise<void> {
    this.completed.push({ message, options });
  }
}

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

async function withTimeout<T>(
  promise: Promise<T>,
  milliseconds: number,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('operation timed out'));
    }, milliseconds);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

describeIntegration('OutboxRelay (integration)', () => {
  let dataSource: DataSource;
  let jobRepository: PostgresJobRepository;
  let store: PostgresOutboxStore;

  beforeAll(async () => {
    dataSource = new DataSource(
      buildDataSourceOptions(integrationDatabaseUrl),
    );
    await dataSource.initialize();

    const [tables] = await dataSource.query(
      `SELECT
         to_regclass('public.ocr_job') AS ocr_job,
         to_regclass('public.outbox_message') AS outbox_message,
         to_regclass('public.processed_message') AS processed_message`,
    );

    if (
      tables.ocr_job === null ||
      tables.outbox_message === null ||
      tables.processed_message === null
    ) {
      throw new Error(
        'Integration tables are missing; run migration:run against DATABASE_URL first',
      );
    }

    jobRepository = new PostgresJobRepository(dataSource);
    store = new PostgresOutboxStore(dataSource);
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE "processed_message", "outbox_message", "ocr_job" CASCADE',
    );
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  async function createQueuedJob(
    artifactRef: string,
  ): Promise<{ jobId: string; outboxId: string }> {
    const job = OcrJob.create({
      id: randomUUID(),
      artifactRef,
      externalReference: null,
      correlationId: `correlation-${artifactRef}`,
    });
    job.markQueued();
    await jobRepository.createWithOutbox(job, {
      eventType: 'JobQueued',
      payload: toJobQueuedMessage(job),
    });

    const rows = await dataSource.query(
      `SELECT "id" FROM "outbox_message"
       WHERE "aggregate_id" = $1 AND "event_type" = 'JobQueued'`,
      [job.id],
    );

    return { jobId: job.id, outboxId: rows[0].id as string };
  }

  async function createCompletedJob(
    artifactRef: string,
  ): Promise<{ jobId: string; outboxId: string }> {
    const job = OcrJob.create({
      id: randomUUID(),
      artifactRef,
      externalReference: null,
      correlationId: `correlation-${artifactRef}`,
    });
    job.markQueued();
    job.markProcessing();
    job.markSucceeded({
      resultRef: `results/${artifactRef}.pdf`,
      text: 'synthetic text',
      pageCount: 1,
      warnings: [],
    });
    await jobRepository.createWithOutbox(job, {
      eventType: 'OcrCompleted',
      payload: toOcrCompletedMessage(job),
    });

    const rows = await dataSource.query(
      `SELECT "id" FROM "outbox_message"
       WHERE "aggregate_id" = $1 AND "event_type" = 'OcrCompleted'`,
      [job.id],
    );

    return { jobId: job.id, outboxId: rows[0].id as string };
  }

  it('marks PUBLISHED only after the publisher confirms', async () => {
    const { outboxId } = await createQueuedJob('documents/relay-confirm.pdf');
    const started = deferred();
    const release = deferred();
    const publisher = new RecordingPublisher();
    publisher.onQueued = async () => {
      started.resolve();
      await release.promise;
    };
    const relay = new OutboxRelay(store, publisher, relayConfig);

    const run = relay.runOnce();
    await started.promise;

    const pendingRows = await dataSource.query(
      'SELECT "status", "published_at" FROM "outbox_message" WHERE "id" = $1',
      [outboxId],
    );
    expect(pendingRows[0].status).toBe('PENDING');
    expect(pendingRows[0].published_at).toBeNull();

    release.resolve();
    await run;

    const publishedRows = await dataSource.query(
      'SELECT "status", "published_at" FROM "outbox_message" WHERE "id" = $1',
      [outboxId],
    );
    expect(publishedRows[0].status).toBe('PUBLISHED');
    expect(publishedRows[0].published_at).not.toBeNull();
    expect(publisher.queued).toHaveLength(1);
    expect(publisher.queued[0].options).toEqual({
      messageId: outboxId,
      attempt: 1,
    });
  });

  it('increments attempts on broker failure and marks FAILED at the maximum', async () => {
    const { outboxId } = await createQueuedJob('documents/relay-failure.pdf');
    const publisher = new RecordingPublisher();
    publisher.failQueued = true;
    const relay = new OutboxRelay(store, publisher, relayConfig);

    await relay.runOnce();

    const failedOnce = await dataSource.query(
      'SELECT "status", "attempts", "published_at" FROM "outbox_message" WHERE "id" = $1',
      [outboxId],
    );
    expect(failedOnce[0].status).toBe('PENDING');
    expect(failedOnce[0].attempts).toBe(1);
    expect(failedOnce[0].published_at).toBeNull();

    await dataSource.query(
      'UPDATE "outbox_message" SET "attempts" = $2 WHERE "id" = $1',
      [outboxId, relayConfig.maxAttempts - 1],
    );
    await relay.runOnce();

    const failedAtMax = await dataSource.query(
      'SELECT "status", "attempts", "published_at" FROM "outbox_message" WHERE "id" = $1',
      [outboxId],
    );
    expect(failedAtMax[0].status).toBe('FAILED');
    expect(failedAtMax[0].attempts).toBe(relayConfig.maxAttempts);
    expect(failedAtMax[0].published_at).toBeNull();
  });

  it('stops the batch after the first publish failure', async () => {
    const first = await createQueuedJob('documents/relay-batch-a.pdf');
    const second = await createQueuedJob('documents/relay-batch-b.pdf');
    await dataSource.query(
      'UPDATE "outbox_message" SET "created_at" = now() - interval \'1 minute\' WHERE "id" = $1',
      [first.outboxId],
    );
    await dataSource.query(
      'UPDATE "outbox_message" SET "created_at" = now() WHERE "id" = $1',
      [second.outboxId],
    );

    const publisher = new RecordingPublisher();
    publisher.failQueued = true;
    const relay = new OutboxRelay(store, publisher, {
      ...relayConfig,
      batchSize: 2,
    });

    await expect(relay.runOnce()).resolves.toEqual({
      published: 0,
      failed: 1,
    });
    expect(publisher.attempted).toEqual([first.outboxId]);

    const rows = await dataSource.query(
      'SELECT "id", "status", "attempts" FROM "outbox_message" WHERE "id" IN ($1, $2)',
      [first.outboxId, second.outboxId],
    );
    const byId = new Map(
      rows.map(
        (row: { id: string; status: string; attempts: number }) =>
          [row.id, row] as const,
      ),
    );
    expect(byId.get(first.outboxId)).toMatchObject({
      status: 'PENDING',
      attempts: 1,
    });
    expect(byId.get(second.outboxId)).toMatchObject({
      status: 'PENDING',
      attempts: 0,
    });
  });

  it('publishes the outbox_message id as messageId for OcrCompleted', async () => {
    const { outboxId } = await createCompletedJob('documents/relay-completed.pdf');
    const publisher = new RecordingPublisher();
    const relay = new OutboxRelay(store, publisher, relayConfig);

    await relay.runOnce();

    expect(publisher.completed).toHaveLength(1);
    expect(publisher.completed[0].options.messageId).toBe(outboxId);
  });

  it('does not let two concurrent relays publish the same row', async () => {
    const first = await createQueuedJob('documents/relay-concurrent-a.pdf');
    const second = await createQueuedJob('documents/relay-concurrent-b.pdf');
    await dataSource.query(
      'UPDATE "outbox_message" SET "created_at" = now() - interval \'1 minute\' WHERE "id" = $1',
      [first.outboxId],
    );
    await dataSource.query(
      'UPDATE "outbox_message" SET "created_at" = now() WHERE "id" = $1',
      [second.outboxId],
    );

    const started = deferred();
    const release = deferred();
    let calls = 0;
    const publisher = new RecordingPublisher();
    publisher.onQueued = async () => {
      calls += 1;

      if (calls === 1) {
        started.resolve();
        await release.promise;
      }
    };
    const firstRelay = new OutboxRelay(store, publisher, {
      ...relayConfig,
      batchSize: 1,
    });
    const secondRelay = new OutboxRelay(store, publisher, {
      ...relayConfig,
      batchSize: 1,
    });

    const firstRun = firstRelay.runOnce();
    await started.promise;
    const secondRun = secondRelay.runOnce();

    try {
      await withTimeout(secondRun, 2000);
      expect(new Set(publisher.attempted)).toEqual(
        new Set([first.outboxId, second.outboxId]),
      );
    } finally {
      release.resolve();
      await firstRun;
    }

    const rows = await dataSource.query(
      'SELECT "status" FROM "outbox_message" WHERE "id" IN ($1, $2)',
      [first.outboxId, second.outboxId],
    );
    expect(rows.map((row: { status: string }) => row.status)).toEqual([
      'PUBLISHED',
      'PUBLISHED',
    ]);
  });
});
