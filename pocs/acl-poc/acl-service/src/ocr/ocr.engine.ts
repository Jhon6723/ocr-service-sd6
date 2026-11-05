import { Inject, Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { PocConfig } from '../config';
import { POC_CONFIG } from '../config.provider';
import { OcrErrorCode, OcrJob, OcrJobResult } from './ocr.types';

const execFileAsync = promisify(execFile);

export const OCR_ENGINE = Symbol('OCR_ENGINE');

export class OcrEngineFailure extends Error {
  constructor(
    public readonly code: OcrErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Port towards the OCR engine (ADR-0005 / C3-4).
 * Isolates Scribe.js so replacing it with the fallback (PaddleOCR ONNX) or a
 * mock does not touch the application layer.
 */
export interface OcrEngine {
  recognize(job: OcrJob): Promise<OcrJobResult>;
}

const MIME_TO_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

function resolveExtension(filename: string, mimeType: string): string {
  const fromMime = MIME_TO_EXT[mimeType];
  if (fromMime) return fromMime;
  const ext = path.extname(filename).toLowerCase();
  return ext || '.pdf';
}

function resolveRunnerPath(): string {
  const adjacent = path.join(__dirname, 'scribe-runner.mjs');
  if (existsSync(adjacent)) return adjacent;
  return path.resolve(__dirname, '../../src/ocr/scribe-runner.mjs');
}

interface RunnerMeta {
  text: string;
  page_count: number;
  has_archive: boolean;
  warnings: string[];
}

/**
 * Real OCR adapter backed by scribe.js-ocr (ADR-0005).
 * Executes recognition in an isolated Node ESM child process outside the main
 * HTTP event loop, one job at a time per replica (prefetch 1 equivalent),
 * using an ephemeral temporary directory per job (12FA Factor VI).
 */
@Injectable()
export class ScribeOcrEngine implements OcrEngine {
  private queue: Promise<unknown> = Promise.resolve();

  async recognize(job: OcrJob): Promise<OcrJobResult> {
    const run = this.queue.then(() => this.executeJob(job));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async executeJob(job: OcrJob): Promise<OcrJobResult> {
    if (job.options.simulate_delay_ms && job.options.simulate_delay_ms > 0) {
      await new Promise((r) =>
        setTimeout(r, job.options.simulate_delay_ms).unref(),
      );
    }

    const ext = resolveExtension(job.filename, job.mimeType);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ocr-scribe-'));
    const inputPath = path.join(tmpDir, `input${ext}`);
    const metaOutPath = path.join(tmpDir, 'result.json');
    const pdfOutPath = path.join(tmpDir, 'archive.pdf');

    try {
      const bytes = Buffer.from(job.contentBase64, 'base64');
      await fs.writeFile(inputPath, bytes);

      const mode = (job.options.ocr_mode ?? 'auto').toLowerCase();
      const langs = job.options.language ?? 'spa';
      const produceArchive = job.options.produce_archive !== false;
      const runnerPath = resolveRunnerPath();

      try {
        await execFileAsync(
          process.execPath,
          [
            runnerPath,
            inputPath,
            metaOutPath,
            pdfOutPath,
            mode,
            langs,
            String(produceArchive),
          ],
          {
            timeout: 120000,
            maxBuffer: 10 * 1024 * 1024,
          },
        );
      } catch (err) {
        throw this.mapError(err);
      }

      const metaRaw = await fs.readFile(metaOutPath, 'utf8');
      const meta = JSON.parse(metaRaw) as RunnerMeta;

      const artifacts: OcrJobResult['artifacts'] = [
        {
          kind: 'sidecar_text',
          content_base64: Buffer.from(meta.text, 'utf8').toString('base64'),
        },
      ];

      if (meta.has_archive) {
        const pdfBytes = await fs.readFile(pdfOutPath);
        artifacts.push({
          kind: 'searchable_pdf',
          content_base64: pdfBytes.toString('base64'),
        });
      }

      return {
        text: meta.text,
        page_count: meta.page_count,
        artifacts,
        warnings: meta.warnings ?? [],
      };
    } finally {
      await fs
        .rm(tmpDir, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }

  private mapError(err: unknown): OcrEngineFailure {
    if (err instanceof OcrEngineFailure) return err;
    const stderr =
      typeof err === 'object' && err !== null && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr ?? '')
        : '';
    const baseMsg = err instanceof Error ? err.message : String(err);
    const message = (stderr.trim() || baseMsg).trim();
    const lower = message.toLowerCase();
    if (lower.includes('encrypt') || lower.includes('password')) {
      return new OcrEngineFailure(
        OcrErrorCode.EncryptedPdf,
        `Document is encrypted: ${message}`,
      );
    }
    if (lower.includes('unsupported') || lower.includes('no relevant files')) {
      return new OcrEngineFailure(
        OcrErrorCode.UnsupportedMediaType,
        message,
      );
    }
    return new OcrEngineFailure(
      OcrErrorCode.Internal,
      `Scribe.js OCR failed: ${message}`,
    );
  }
}

/**
 * Deterministic mock adapter retained for fast contract, error-mapping and
 * timeout tests.
 */
@Injectable()
export class MockOcrEngine implements OcrEngine {
  constructor(@Inject(POC_CONFIG) private readonly config: PocConfig) {}

  async recognize(job: OcrJob): Promise<OcrJobResult> {
    const delay =
      job.options.simulate_delay_ms ?? this.config.ocrMockDelayMs;
    if (delay > 0) {
      await new Promise((r) => setTimeout(r, delay).unref());
    }

    const text = [
      `[MOCK OCR] Extracted text for "${job.filename}".`,
      `Simulated engine output — no real OCR was performed.`,
      `mime_type=${job.mimeType} mode=${job.options.ocr_mode ?? 'auto'} language=${job.options.language ?? 'spa'}`,
    ].join('\n');
    const produceArchive = job.options.produce_archive !== false;
    const artifacts: OcrJobResult['artifacts'] = [
      {
        kind: 'sidecar_text',
        content_base64: Buffer.from(text).toString('base64'),
      },
    ];
    if (produceArchive) {
      artifacts.push({
        kind: 'searchable_pdf',
        content_base64: Buffer.from(MOCK_ARCHIVE_PDF).toString('base64'),
      });
    }
    return { text, page_count: 2, artifacts, warnings: ['mock result'] };
  }
}

const MOCK_ARCHIVE_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj
trailer<</Root 1 0 R>>
%%EOF`;
