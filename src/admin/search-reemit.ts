import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from '../shared/config/database-options';

export const DEFAULT_REEMIT_LIMIT = 500;
export const SEARCH_ADMIN_SCOPE = 'search:admin';
const REQUEST_TIMEOUT_MS = 15_000;

export interface ReemitWindow {
  dateFrom?: string;
  dateTo?: string;
}

export interface SucceededJobRow {
  id: string;
  externalReference: string | null;
  correlationId: string;
  resultText: string | null;
  resultRef: string | null;
  resultPageCount: number | null;
  options: Record<string, unknown> | null;
  updatedAt: Date;
  /** outbox_message.id: identidad estable del evento original. */
  eventId: string;
  /** outbox_message.created_at: occurred_at original del evento. */
  eventOccurredAt: Date;
  /** created_at documental registrado en el payload del outbox (ADR-0015). */
  documentCreatedAt: string | null;
  /** metadata del payload del outbox, propagada tal cual (best-effort). */
  metadata: Record<string, unknown> | null;
}

export interface ReemitEventBody {
  event_id: string;
  occurred_at: string;
  job_id: string;
  external_reference: string;
  correlation_id: string;
  text: string;
  language: string;
  page_count: number;
  result_ref: string;
  created_at?: string;
  metadata?: Record<string, unknown>;
}

export type ReemitSkipReason = 'missing_external_reference' | 'missing_result_ref';

export interface ReemitPlanItem {
  jobId: string;
  eventId: string;
  documentId: string;
  body: ReemitEventBody;
}

export interface ReemitSkipItem {
  jobId: string;
  eventId: string;
  reason: ReemitSkipReason;
}

export interface ReemitPlan {
  items: ReemitPlanItem[];
  skipped: ReemitSkipItem[];
}

export interface ReemitSummary extends ReemitPlan {
  window: ReemitWindow;
  dryRun: boolean;
  scanned: number;
  indexed: number;
  duplicates: number;
  failed: Array<{ jobId: string; eventId: string; status: number; message: string }>;
}

export interface SearchClientConfig {
  searchServiceUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
}

/**
 * Trabajos SUCCEEDED con su evento OcrCompleted registrado en la outbox.
 * La outbox es la fuente de verdad del evento (id y payload); los campos
 * enriquecidos del ADR-0015 se reconstruyen desde ocr_job, que conserva
 * el resultado durable del OCR.
 */
export async function listSucceededJobsWithEvents(
  dataSource: DataSource,
  window: ReemitWindow,
  limit: number,
): Promise<SucceededJobRow[]> {
  return (await dataSource.query(
    `SELECT
       j.id AS "id",
       j.external_reference AS "externalReference",
       j.correlation_id AS "correlationId",
       j.result_text AS "resultText",
       j.result_ref AS "resultRef",
       j.result_page_count AS "resultPageCount",
       j.options AS "options",
       j.updated_at AS "updatedAt",
       o.id AS "eventId",
       o.created_at AS "eventOccurredAt",
       o.payload ->> 'created_at' AS "documentCreatedAt",
       o.payload -> 'metadata' AS "metadata"
     FROM "ocr_job" j
     JOIN "outbox_message" o
       ON o.aggregate_id = j.id AND o.event_type = 'OcrCompleted'
     WHERE j.status = 'SUCCEEDED'
       AND ($1::timestamptz IS NULL OR j.updated_at >= $1)
       AND ($2::timestamptz IS NULL OR j.updated_at < $2)
     ORDER BY j.updated_at ASC
     LIMIT $3`,
    [window.dateFrom ?? null, window.dateTo ?? null, limit],
  )) as SucceededJobRow[];
}

function readLanguage(options: Record<string, unknown> | null): string {
  const language = options?.['language'];

  return typeof language === 'string' && language.trim().length > 0
    ? language
    : 'spa';
}

/**
 * Construye el cuerpo del espejo HTTP del contrato ADR-0015 a partir del
 * trabajo SUCCEEDED. Los trabajos sin external_reference o sin
 * result_ref no son reemitibles (el contrato los rechazaria): se
 * reportan como skipped en vez de fallar el lote.
 */
export function buildReemitPlan(rows: SucceededJobRow[]): ReemitPlan {
  const items: ReemitPlanItem[] = [];
  const skipped: ReemitSkipItem[] = [];

  for (const row of rows) {
    if (row.externalReference === null || row.externalReference.trim().length === 0) {
      skipped.push({ jobId: row.id, eventId: row.eventId, reason: 'missing_external_reference' });
      continue;
    }

    if (row.resultRef === null || row.resultRef.trim().length === 0) {
      skipped.push({ jobId: row.id, eventId: row.eventId, reason: 'missing_result_ref' });
      continue;
    }

    items.push({
      jobId: row.id,
      eventId: row.eventId,
      documentId: row.externalReference,
      body: {
        event_id: row.eventId,
        occurred_at: row.eventOccurredAt.toISOString(),
        job_id: row.id,
        external_reference: row.externalReference,
        correlation_id: row.correlationId,
        text: row.resultText ?? '',
        language: readLanguage(row.options),
        page_count: row.resultPageCount ?? 0,
        result_ref: row.resultRef,
        ...(row.documentCreatedAt !== null ? { created_at: row.documentCreatedAt } : {}),
        ...(row.metadata !== null ? { metadata: row.metadata } : {}),
      },
    });
  }

  return { items, skipped };
}

interface TokenResponse {
  access_token: string;
  expires_in?: number;
}

export interface SearchTokenProvider {
  getToken(): Promise<string>;
}

export class SearchServiceTokenProvider implements SearchTokenProvider {
  private cachedToken: { token: string; expiresAt: number } | null = null;

  constructor(private readonly config: SearchClientConfig) {}

  async getToken(): Promise<string> {
    if (this.cachedToken !== null && this.cachedToken.expiresAt > Date.now() + 30_000) {
      return this.cachedToken.token;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(this.config.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          scope: SEARCH_ADMIN_SCOPE,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(
          `Token endpoint HTTP ${response.status}: ${await response.text()}`,
        );
      }

      const payload = (await response.json()) as TokenResponse;

      if (typeof payload.access_token !== 'string') {
        throw new Error('Token endpoint response has no access_token');
      }

      const expiresInSeconds =
        typeof payload.expires_in === 'number' && payload.expires_in > 0
          ? payload.expires_in
          : 300;

      this.cachedToken = {
        token: payload.access_token,
        expiresAt: Date.now() + expiresInSeconds * 1000,
      };

      return payload.access_token;
    } finally {
      clearTimeout(timer);
    }
  }
}

export class SearchServiceAdminClient {
  constructor(
    private readonly config: SearchClientConfig,
    private readonly tokens: SearchTokenProvider = new SearchServiceTokenProvider(config),
  ) {}

  async ingestOcrCompleted(body: ReemitEventBody): Promise<{ status: string }> {
    const response = await this.request('/v1/events/ocr-completed', {
      method: 'POST',
      body: JSON.stringify(body),
    });

    return (await response.json()) as { status: string };
  }

  async listIndexedIds(window: ReemitWindow): Promise<{ total: number; document_ids: string[]; truncated: boolean }> {
    const params = new URLSearchParams();
    if (window.dateFrom !== undefined) params.set('date_from', window.dateFrom);
    if (window.dateTo !== undefined) params.set('date_to', window.dateTo);

    const query = params.toString();
    const response = await this.request(
      `/v1/admin/indexed-documents${query ? `?${query}` : ''}`,
    );

    return (await response.json()) as { total: number; document_ids: string[]; truncated: boolean };
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.tokens.getToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${this.config.searchServiceUrl}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(init.headers ?? {}),
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`search-service HTTP ${response.status} on ${path}`);
      }

      return response;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Re-emite los eventos OcrCompleted de los trabajos SUCCEEDED de la
 * ventana hacia el espejo HTTP de search-service (backfill / replay de
 * la outbox). Con dryRun solo construye y reporta el plan.
 */
export async function runReemit(
  databaseUrl: string,
  clientConfig: SearchClientConfig,
  options: { window: ReemitWindow; limit: number; dryRun: boolean },
): Promise<ReemitSummary> {
  const dataSource = new DataSource(buildDataSourceOptions(databaseUrl));
  await dataSource.initialize();

  try {
    const rows = await listSucceededJobsWithEvents(dataSource, options.window, options.limit);
    const plan = buildReemitPlan(rows);
    const summary: ReemitSummary = {
      ...plan,
      window: options.window,
      dryRun: options.dryRun,
      scanned: rows.length,
      indexed: 0,
      duplicates: 0,
      failed: [],
    };

    if (options.dryRun) {
      return summary;
    }

    const client = new SearchServiceAdminClient(clientConfig);

    for (const item of plan.items) {
      try {
        const result = await client.ingestOcrCompleted(item.body);
        if (result.status === 'DUPLICATE') {
          summary.duplicates += 1;
        } else {
          summary.indexed += 1;
        }
      } catch (error) {
        summary.failed.push({
          jobId: item.jobId,
          eventId: item.eventId,
          status: 0,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return summary;
  } finally {
    await dataSource.destroy();
  }
}

export interface ReconcileSummary extends ReemitSummary {
  expected: number;
  missing: string[];
}

/**
 * Reconciliacion por ventana temporal (poc-busqueda-cap-evaluacion.md
 * 6.3.3): compara los external_reference SUCCEEDED contra los IDs
 * indexados reportados por search-service y re-emite solo los faltantes.
 */
export async function runReconcile(
  databaseUrl: string,
  clientConfig: SearchClientConfig,
  options: { window: ReemitWindow; limit: number; dryRun: boolean },
): Promise<ReconcileSummary> {
  const dataSource = new DataSource(buildDataSourceOptions(databaseUrl));
  await dataSource.initialize();

  try {
    const rows = await listSucceededJobsWithEvents(dataSource, options.window, options.limit);
    const plan = buildReemitPlan(rows);

    const client = new SearchServiceAdminClient(clientConfig);
    const indexed = await client.listIndexedIds(options.window);

    if (indexed.truncated) {
      throw new Error(
        'search-service reports a truncated indexed-documents window; narrow the window and retry',
      );
    }

    const indexedIds = new Set(indexed.document_ids);
    const missingItems = plan.items.filter(
      (item) => !indexedIds.has(item.documentId),
    );

    const summary: ReconcileSummary = {
      ...plan,
      items: missingItems,
      window: options.window,
      dryRun: options.dryRun,
      scanned: rows.length,
      expected: plan.items.length,
      missing: missingItems.map((item) => item.documentId),
      indexed: 0,
      duplicates: 0,
      failed: [],
    };

    if (options.dryRun) {
      return summary;
    }

    for (const item of missingItems) {
      try {
        const result = await client.ingestOcrCompleted(item.body);
        if (result.status === 'DUPLICATE') {
          summary.duplicates += 1;
        } else {
          summary.indexed += 1;
        }
      } catch (error) {
        summary.failed.push({
          jobId: item.jobId,
          eventId: item.eventId,
          status: 0,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return summary;
  } finally {
    await dataSource.destroy();
  }
}
