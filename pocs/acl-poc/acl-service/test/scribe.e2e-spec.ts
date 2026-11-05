import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json } from 'express';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import 'reflect-metadata';
import { AppModule } from '../src/app.module';

const PORT = 3211;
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

describe('Real Scribe.js OCR engine over the ACL and OCR surfaces (ADR-0005)', () => {
  let app: INestApplication;
  let samplePdfBase64: string;

  beforeAll(async () => {
    process.env.PORT = String(PORT);
    process.env.ACL_BEARER_TOKEN = ACL_TOKEN;
    process.env.OCR_BEARER_TOKEN = OCR_TOKEN;
    process.env.OCR_API_URL = BASE;
    process.env.OCR_ENGINE = 'scribe';
    process.env.ACL_TIMEOUT_MS = '60000';
    process.env.ACL_POLL_INTERVAL_MS = '200';

    const samplePath = path.resolve(
      __dirname,
      '../../samples/multi-page-digital.pdf',
    );
    const bytes = await fs.readFile(samplePath);
    samplePdfBase64 = bytes.toString('base64');

    app = await NestFactory.create(AppModule, { logger: false });
    app.use(json({ limit: '25mb' }));
    await app.listen(PORT);
  }, 30000);

  afterAll(async () => {
    await app?.close();
  }, 30000);

  it(
    'extracts real text and produces a searchable PDF in auto mode',
    async () => {
      const res = await fetch(`${BASE}/acl/v1/parse`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ACL_TOKEN}`,
        },
        body: JSON.stringify({
          filename: 'multi-page-digital.pdf',
          mime_type: 'application/pdf',
          document_base64: samplePdfBase64,
          options: {
            ocr_mode: 'auto',
            language: 'eng',
            produce_archive: true,
          },
        }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as ParseOkBody;
      expect(body.job_id).toBeTruthy();
      expect(body.page_count).toBe(3);
      expect(body.text).toContain('This is a multi page document. Page 1.');
      expect(body.text).toContain('This is a multi page document. Page 2.');
      expect(body.text).toContain('This is a multi page document. Page 3.');
      expect(body.archive_base64).toBeTruthy();
      const archiveBytes = Buffer.from(body.archive_base64!, 'base64');
      expect(archiveBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(archiveBytes.length).toBeGreaterThan(1000);
    },
    60000,
  );

  it(
    'runs full optical recognition when ocr_mode=redo',
    async () => {
      const res = await fetch(`${BASE}/acl/v1/parse`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${ACL_TOKEN}`,
        },
        body: JSON.stringify({
          filename: 'multi-page-digital.pdf',
          mime_type: 'application/pdf',
          document_base64: samplePdfBase64,
          options: {
            ocr_mode: 'redo',
            language: 'eng',
            produce_archive: true,
          },
        }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as ParseOkBody;
      expect(body.page_count).toBe(3);
      expect(body.text).toContain('This is a multi page document');
      expect(body.archive_base64).toBeTruthy();
    },
    60000,
  );
});
