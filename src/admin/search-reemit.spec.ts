import { DataSource } from 'typeorm';
import {
  buildReemitPlan,
  listSucceededJobsWithEvents,
  ReemitWindow,
  runReconcile,
  SearchServiceAdminClient,
  SearchServiceTokenProvider,
  SucceededJobRow,
} from './search-reemit';

jest.mock('typeorm', () => {
  const actual = jest.requireActual('typeorm');

  return { ...actual, DataSource: jest.fn() };
});

const mockedDataSource = DataSource as unknown as jest.Mock;

const CLIENT_CONFIG = {
  searchServiceUrl: 'http://search-api.test',
  tokenUrl: 'http://keycloak.test/token',
  clientId: 'search-admin',
  clientSecret: 'secret',
};

function makeRow(overrides: Partial<SucceededJobRow> = {}): SucceededJobRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    externalReference: 'doc-1',
    correlationId: 'corr-1',
    resultText: 'texto del documento',
    resultRef: 'outputs/job-1/archive.pdf',
    resultPageCount: 2,
    options: { language: 'eng' },
    updatedAt: new Date('2026-11-20T12:00:00Z'),
    eventId: 'evt-1',
    eventOccurredAt: new Date('2026-11-20T12:00:05Z'),
    documentCreatedAt: null,
    metadata: null,
    ...overrides,
  };
}

describe('listSucceededJobsWithEvents', () => {
  it('binds the window and limit and joins the outbox events', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const dataSource = { query } as unknown as DataSource;
    const window: ReemitWindow = {
      dateFrom: '2026-11-19T00:00:00.000Z',
      dateTo: '2026-11-20T00:00:00.000Z',
    };

    await listSucceededJobsWithEvents(dataSource, window, 100);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('j.status = \'SUCCEEDED\''),
      ['2026-11-19T00:00:00.000Z', '2026-11-20T00:00:00.000Z', 100],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('JOIN "outbox_message" o'),
      expect.anything(),
    );
  });
});

describe('buildReemitPlan', () => {
  it('builds the ADR-0015 mirror body from the job and the outbox event', () => {
    const { items, skipped } = buildReemitPlan([
      makeRow({
        documentCreatedAt: '2026-11-01T08:30:00.000Z',
        metadata: { title: 'Factura', tags: ['e2e'] },
      }),
    ]);

    expect(skipped).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0].documentId).toBe('doc-1');
    expect(items[0].body).toEqual({
      event_id: 'evt-1',
      occurred_at: '2026-11-20T12:00:05.000Z',
      job_id: '11111111-1111-4111-8111-111111111111',
      external_reference: 'doc-1',
      correlation_id: 'corr-1',
      text: 'texto del documento',
      language: 'eng',
      page_count: 2,
      result_ref: 'outputs/job-1/archive.pdf',
      created_at: '2026-11-01T08:30:00.000Z',
      metadata: { title: 'Factura', tags: ['e2e'] },
    });
  });

  it('defaults language to spa and drops absent optional fields', () => {
    const { items } = buildReemitPlan([makeRow({ options: null })]);

    expect(items[0].body.language).toBe('spa');
    expect(items[0].body).not.toHaveProperty('created_at');
    expect(items[0].body).not.toHaveProperty('metadata');
  });

  it('skips rows without external_reference or result_ref', () => {
    const { items, skipped } = buildReemitPlan([
      makeRow({ id: 'job-no-ext', externalReference: null }),
      makeRow({ id: 'job-no-ref', resultRef: null }),
      makeRow(),
    ]);

    expect(items).toHaveLength(1);
    expect(skipped).toEqual([
      { jobId: 'job-no-ext', eventId: 'evt-1', reason: 'missing_external_reference' },
      { jobId: 'job-no-ref', eventId: 'evt-1', reason: 'missing_result_ref' },
    ]);
  });
});

describe('SearchServiceTokenProvider', () => {
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('fetches a client credentials token with the search:admin scope', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'token-1', expires_in: 300 }),
    });

    const provider = new SearchServiceTokenProvider(CLIENT_CONFIG);

    await expect(provider.getToken()).resolves.toBe('token-1');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(CLIENT_CONFIG.tokenUrl);
    expect(init.method).toBe('POST');
    const body = init.body as URLSearchParams;
    expect(body.get('grant_type')).toBe('client_credentials');
    expect(body.get('scope')).toBe('search:admin');
    expect(body.get('client_id')).toBe('search-admin');
  });

  it('reuses the cached token until near expiry', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'token-1', expires_in: 300 }),
    });

    const provider = new SearchServiceTokenProvider(CLIENT_CONFIG);

    await provider.getToken();
    await provider.getToken();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('SearchServiceAdminClient', () => {
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;
  const tokens = { getToken: jest.fn().mockResolvedValue('token-1') };

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('requests the indexed ids window with the admin token', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ total: 1, document_ids: ['doc-1'], truncated: false }),
    });

    const client = new SearchServiceAdminClient(CLIENT_CONFIG, tokens);

    const result = await client.listIndexedIds({
      dateFrom: '2026-11-19T00:00:00.000Z',
      dateTo: '2026-11-20T00:00:00.000Z',
    });

    expect(result.document_ids).toEqual(['doc-1']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'http://search-api.test/v1/admin/indexed-documents?date_from=2026-11-19T00%3A00%3A00.000Z&date_to=2026-11-20T00%3A00%3A00.000Z',
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer token-1',
    );
  });

  it('posts an event body to the mirror endpoint', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ status: 'INDEXED' }),
    });

    const client = new SearchServiceAdminClient(CLIENT_CONFIG, tokens);
    const body = buildReemitPlan([makeRow()]).items[0].body;

    await expect(client.ingestOcrCompleted(body)).resolves.toEqual({
      status: 'INDEXED',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://search-api.test/v1/events/ocr-completed');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toMatchObject({
      event_id: 'evt-1',
    });
  });

  it('surfaces HTTP failures', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503, text: async () => 'down' });

    const client = new SearchServiceAdminClient(CLIENT_CONFIG, tokens);

    await expect(client.listIndexedIds({})).rejects.toThrow(
      'search-service HTTP 503',
    );
  });
});

describe('runReconcile', () => {
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;
  const query = jest.fn();
  const dataSourceStub = {
    initialize: jest.fn().mockResolvedValue(undefined),
    query,
    destroy: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    fetchMock.mockReset();
    query.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    mockedDataSource.mockImplementation(() => dataSourceStub);
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  const window: ReemitWindow = {
    dateFrom: '2026-11-19T00:00:00.000Z',
    dateTo: '2026-11-21T00:00:00.000Z',
  };

  function mockSearchApi(indexedIds: string[], truncated = false): void {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === CLIENT_CONFIG.tokenUrl) {
        return {
          ok: true,
          json: async () => ({ access_token: 'token-1', expires_in: 300 }),
        };
      }

      if (url.startsWith('http://search-api.test/v1/admin/indexed-documents')) {
        return {
          ok: true,
          json: async () => ({
            total: indexedIds.length,
            document_ids: indexedIds,
            truncated,
          }),
        };
      }

      return { ok: true, json: async () => ({ status: 'INDEXED' }) };
    });
  }

  it('re-emits only the documents missing from the index', async () => {
    query.mockResolvedValue([makeRow(), makeRow({ id: 'job-2', externalReference: 'doc-2', eventId: 'evt-2' })]);
    mockSearchApi(['doc-1']);

    const summary = await runReconcile('postgres://x', CLIENT_CONFIG, {
      window,
      limit: 100,
      dryRun: false,
    });

    expect(summary.expected).toBe(2);
    expect(summary.missing).toEqual(['doc-2']);
    expect(summary.indexed).toBe(1);

    const mirrorCalls = fetchMock.mock.calls.filter(([url]: [string]) =>
      url.startsWith('http://search-api.test/v1/events/ocr-completed'),
    );
    expect(mirrorCalls).toHaveLength(1);
    expect(JSON.parse((mirrorCalls[0][1] as RequestInit).body as string)).toMatchObject({
      event_id: 'evt-2',
      external_reference: 'doc-2',
    });
  });

  it('does not post anything on dry-run and reports the missing ids', async () => {
    query.mockResolvedValue([makeRow()]);
    mockSearchApi([]);

    const summary = await runReconcile('postgres://x', CLIENT_CONFIG, {
      window,
      limit: 100,
      dryRun: true,
    });

    expect(summary.dryRun).toBe(true);
    expect(summary.missing).toEqual(['doc-1']);
    expect(
      fetchMock.mock.calls.filter(([url]: [string]) =>
        url.startsWith('http://search-api.test/v1/events/'),
      ),
    ).toHaveLength(0);
  });

  it('fails when the indexed window is truncated', async () => {
    query.mockResolvedValue([makeRow()]);
    mockSearchApi([], true);

    await expect(
      runReconcile('postgres://x', CLIENT_CONFIG, {
        window,
        limit: 100,
        dryRun: true,
      }),
    ).rejects.toThrow('truncated indexed-documents window');
  });
});
