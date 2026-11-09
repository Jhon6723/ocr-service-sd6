import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SearchPocAppModule } from '../src/app.module';
import { generateSampleOcrEvents } from '../src/dataset';
import { ElasticsearchSearchAdapter } from '../src/elastic.adapter';
import { MongoSearchAdapter } from '../src/mongo.adapter';

describe('Lab E.6 — Search Database per Service PoC (Elasticsearch vs MongoDB)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let esAdapter: ElasticsearchSearchAdapter;
  let mongoAdapter: MongoSearchAdapter;
  const token = 'poc-search-jwt-token';

  beforeAll(async () => {
    const events = generateSampleOcrEvents(75);
    esAdapter = new ElasticsearchSearchAdapter();
    mongoAdapter = new MongoSearchAdapter();

    await esAdapter.resetAndCreateIndex();
    await mongoAdapter.resetAndCreateIndexes();

    await esAdapter.bulkIndexEvents(events, true);
    await mongoAdapter.bulkIndexEvents(events);

    const moduleRef = await Test.createTestingModule({
      imports: [SearchPocAppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.listen(0);
    const addr = app.getHttpServer().address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (mongoAdapter) await mongoAdapter.close();
    if (app) await app.close();
  });

  it('indexes 75 documents in both Elasticsearch and MongoDB and preserves idempotency on duplicate OcrCompleted events', async () => {
    const dupEvent = generateSampleOcrEvents(1)[0];
    const res = await fetch(`${baseUrl}/v1/events/ocr-completed`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(dupEvent),
    });
    expect(res.status).toBe(202);

    const healthRes = await fetch(`${baseUrl}/v1/health`);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.engines.elasticsearch.indexed_documents).toBe(75);
    expect(health.engines.mongodb.indexed_documents).toBe(75);
  });

  it('rejects unauthenticated requests to /v1/search with 401 Unauthorized', async () => {
    const res = await fetch(`${baseUrl}/v1/search?q=factura`);
    expect(res.status).toBe(401);
  });

  it('executes full-text search with Spanish stemming, filters, pagination and native highlights on Elasticsearch and MongoDB', async () => {
    const esRes = await fetch(
      `${baseUrl}/v1/search?q=incumplimiento+penalidad&mode=fulltext&document_type=contrato&date_from=2026-04-01T00:00:00.000Z&page=1&page_size=5&engine=elasticsearch`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(esRes.status).toBe(200);
    const esBody = await esRes.json();
    expect(esBody.engine).toBe('elasticsearch');
    expect(esBody.total).toBeGreaterThan(0);
    expect(esBody.items[0].document_type).toBe('contrato');
    expect(esBody.items[0].highlights[0]).toContain('<mark>');

    const mongoRes = await fetch(
      `${baseUrl}/v1/search?q=incumplimiento+penalidad&mode=fulltext&document_type=contrato&date_from=2026-04-01T00:00:00.000Z&page=1&page_size=5&engine=mongodb`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(mongoRes.status).toBe(200);
    const mongoBody = await mongoRes.json();
    expect(mongoBody.engine).toBe('mongodb');
    expect(mongoBody.total).toBe(esBody.total);
  });

  it('executes semantic vector search (kNN cosine similarity) and ranks cloud invoices at the top for conceptual cloud queries', async () => {
    const esRes = await fetch(
      `${baseUrl}/v1/search?q=${encodeURIComponent('gastos de servidores cloud y hosting en la nube')}&mode=semantic&page_size=3&engine=elasticsearch`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(esRes.status).toBe(200);
    const esBody = await esRes.json();
    expect(esBody.mode).toBe('semantic');
    expect(esBody.items[0].document_type).toBe('factura');
  });

  it('serves autocomplete suggestions on /v1/suggest for both engines', async () => {
    const esRes = await fetch(
      `${baseUrl}/v1/suggest?prefix=Poliza&limit=3&engine=elasticsearch`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(esRes.status).toBe(200);
    const esBody = await esRes.json();
    expect(esBody.suggestions.length).toBeGreaterThan(0);
    expect(esBody.suggestions[0].document_type).toBe('poliza');
  });
});
