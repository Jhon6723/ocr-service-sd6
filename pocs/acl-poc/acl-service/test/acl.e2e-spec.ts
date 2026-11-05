import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json } from 'express';
import 'reflect-metadata';
import { AppModule } from '../src/app.module';

/**
 * End-to-end tests over real HTTP: the ACL surface is exercised exactly the
 * way the monolith's parser plugin will exercise it, and the ACL reaches the
 * OCR surface over the wire (same process, real HTTP).
 */

const PORT = 3210;
const BASE = `http://127.0.0.1:${PORT}`;
const ACL_TOKEN = 'test-acl-token';
const OCR_TOKEN = 'test-ocr-token';

interface ParseOkBody {
  job_id: string;
  text: string;
  archive_base64: string | null;
  page_count: number | null;
  warnings: string[];
}

interface ErrorBody {
  error: { code: string; message: string };
}

interface JobStatusBody {
  job_id: string;
  status: string;
}

interface JobResultBody {
  text: string;
  artifacts: { kind: string; content_base64: string }[];
}

let app: INestApplication;

beforeAll(async () => {
  process.env.PORT = String(PORT);
  process.env.ACL_BEARER_TOKEN = ACL_TOKEN;
  process.env.OCR_BEARER_TOKEN = OCR_TOKEN;
  process.env.OCR_API_URL = BASE;
  process.env.OCR_ENGINE = 'mock';
  process.env.OCR_MOCK_DELAY_MS = '50';
  process.env.ACL_TIMEOUT_MS = '600';
  process.env.ACL_POLL_INTERVAL_MS = '50';

  app = await NestFactory.create(AppModule, { logger: false });
  app.use(json({ limit: '25mb' }));
  await app.listen(PORT);
});

afterAll(async () => {
  await app?.close();
});

function aclHeaders(token: string = ACL_TOKEN) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
  };
}

function parseRequest(overrides: Record<string, unknown> = {}) {
  return {
    filename: 'sample.pdf',
    mime_type: 'application/pdf',
    document_base64: Buffer.from('%PDF-1.4 fake pdf bytes').toString('base64'),
    options: { ocr_mode: 'auto', language: 'spa', produce_archive: true },
    ...overrides,
  };
}

describe('POST /acl/v1/parse (legacy-facing contract)', () => {
  it('returns text + archive in the legacy shape for a valid document', async () => {
    const res = await fetch(`${BASE}/acl/v1/parse`, {
      method: 'POST',
      headers: aclHeaders(),
      body: JSON.stringify(parseRequest()),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ParseOkBody;
    expect(body.job_id).toBeTruthy();
    expect(body.text).toContain('MOCK OCR');
    expect(body.text).toContain('sample.pdf');
    expect(body.archive_base64).toBeTruthy();
    expect(Buffer.from(body.archive_base64!, 'base64').toString()).toContain('%PDF');
    expect(body.page_count).toBeGreaterThan(0);
  });

  it('rejects requests without a bearer token', async () => {
    const res = await fetch(`${BASE}/acl/v1/parse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(parseRequest()),
    });
    expect(res.status).toBe(401);
  });

  it('rejects the OCR-scope token on the ACL surface', async () => {
    const res = await fetch(`${BASE}/acl/v1/parse`, {
      method: 'POST',
      headers: aclHeaders(OCR_TOKEN),
      body: JSON.stringify(parseRequest()),
    });
    expect(res.status).toBe(401);
  });

  it('maps a failed job to a stable error_code', async () => {
    const res = await fetch(`${BASE}/acl/v1/parse`, {
      method: 'POST',
      headers: aclHeaders(),
      body: JSON.stringify(
        parseRequest({ filename: 'encrypted-doc.pdf' }),
      ),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('ENCRYPTED_PDF');
  });

  it('times out when the job exceeds ACL_TIMEOUT_MS', async () => {
    const res = await fetch(`${BASE}/acl/v1/parse`, {
      method: 'POST',
      headers: aclHeaders(),
      body: JSON.stringify(
        parseRequest({ options: { simulate_delay_ms: 5000 } }),
      ),
    });
    expect(res.status).toBe(504);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('OCR_TIMEOUT');
  });

  it('rejects malformed requests with INVALID_REQUEST', async () => {
    const res = await fetch(`${BASE}/acl/v1/parse`, {
      method: 'POST',
      headers: aclHeaders(),
      body: JSON.stringify({ filename: 'x.pdf' }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('INVALID_REQUEST');
  });
});

describe('/v1/ocr/* (new-model surface, consumed by the ACL over HTTP)', () => {
  it('rejects an unsupported media type with UNSUPPORTED_MEDIA_TYPE', async () => {
    const res = await fetch(`${BASE}/v1/ocr/jobs`, {
      method: 'POST',
      headers: aclHeaders(OCR_TOKEN),
      body: JSON.stringify({
        filename: 'notes.docx',
        mime_type: 'application/msword',
        content_base64: Buffer.from('x').toString('base64'),
      }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('serves job status and result with the OCR token', async () => {
    const create = await fetch(`${BASE}/v1/ocr/jobs`, {
      method: 'POST',
      headers: aclHeaders(OCR_TOKEN),
      body: JSON.stringify({
        filename: 'direct.pdf',
        mime_type: 'application/pdf',
        content_base64: Buffer.from('%PDF').toString('base64'),
      }),
    });
    expect(create.status).toBe(202);
    const { job_id } = (await create.json()) as JobStatusBody;

    await new Promise((r) => setTimeout(r, 150));

    const status = await fetch(`${BASE}/v1/ocr/jobs/${job_id}`, {
      headers: { authorization: `Bearer ${OCR_TOKEN}` },
    });
    expect(((await status.json()) as JobStatusBody).status).toBe('SUCCEEDED');

    const result = await fetch(`${BASE}/v1/ocr/jobs/${job_id}/result`, {
      headers: { authorization: `Bearer ${OCR_TOKEN}` },
    });
    const resultBody = (await result.json()) as JobResultBody;
    expect(resultBody.text).toContain('MOCK OCR');
    expect(resultBody.artifacts.length).toBeGreaterThan(0);
  });

  it('rejects the ACL-scope token on the OCR surface', async () => {
    const res = await fetch(`${BASE}/v1/ocr/jobs`, {
      method: 'POST',
      headers: aclHeaders(ACL_TOKEN),
      body: JSON.stringify({
        filename: 'x.pdf',
        mime_type: 'application/pdf',
        content_base64: Buffer.from('x').toString('base64'),
      }),
    });
    expect(res.status).toBe(401);
  });
});
