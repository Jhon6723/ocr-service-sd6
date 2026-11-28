import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import { OcrEngineFailure } from '../../domain/errors/ocr-engine-failure.error';
import type {
  OcrEngine,
  OcrEngineInput,
  OcrEngineResult,
} from '../../domain/ports/ocr-engine.port';
import { scribeRecognitionDuration } from '../../../shared/observability/worker-metrics';
import { SpanStatusCode, trace } from '@opentelemetry/api';

const execFileAsync = promisify(execFile);

export const SCRIBE_TIMEOUT_MS = 120_000;
export const SCRIBE_MAX_BUFFER = 10 * 1024 * 1024;

export interface ScribeOcrEngineOptions {
  runnerPath?: string;
  timeoutMs?: number;
}

const MIME_TO_EXT: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

function resolveExtension(mimeType?: string): string {
  if (mimeType !== undefined) {
    const fromMime = MIME_TO_EXT[mimeType];
    if (fromMime !== undefined) {
      return fromMime;
    }
  }

  return '.pdf';
}

function detectMimeType(document: Uint8Array): string | undefined {
  if (
    document.length >= 5 &&
    document[0] === 0x25 &&
    document[1] === 0x50 &&
    document[2] === 0x44 &&
    document[3] === 0x46 &&
    document[4] === 0x2d
  ) {
    return 'application/pdf';
  }

  if (
    document.length >= 8 &&
    document[0] === 0x89 &&
    document[1] === 0x50 &&
    document[2] === 0x4e &&
    document[3] === 0x47 &&
    document[4] === 0x0d &&
    document[5] === 0x0a &&
    document[6] === 0x1a &&
    document[7] === 0x0a
  ) {
    return 'image/png';
  }

  if (
    document.length >= 3 &&
    document[0] === 0xff &&
    document[1] === 0xd8 &&
    document[2] === 0xff
  ) {
    return 'image/jpeg';
  }

  return undefined;
}

function defaultRunnerPath(): string {
  const adjacent = path.join(__dirname, 'scribe-runner.mjs');
  if (existsSync(adjacent)) {
    return adjacent;
  }

  return path.resolve(__dirname, '../../../../src/jobs/infrastructure/ocr/scribe-runner.mjs');
}

function stringOption(
  options: Readonly<Record<string, unknown>> | undefined,
  key: string,
  fallback: string,
): string {
  const value = options?.[key];
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }

  return fallback;
}

function booleanOption(
  options: Readonly<Record<string, unknown>> | undefined,
  key: string,
  fallback: boolean,
): boolean {
  const value = options?.[key];
  if (typeof value === 'boolean') {
    return value;
  }

  return fallback;
}

interface RunnerMeta {
  text: string;
  page_count: number;
  has_archive: boolean;
  warnings: string[];
}

export class ScribeOcrEngine implements OcrEngine {
  private readonly runnerPath: string;
  private readonly timeoutMs: number;

  constructor(options: ScribeOcrEngineOptions = {}) {
    this.runnerPath = options.runnerPath ?? defaultRunnerPath();
    this.timeoutMs = options.timeoutMs ?? SCRIBE_TIMEOUT_MS;
  }

  async recognize(input: OcrEngineInput): Promise<OcrEngineResult> {
    if (input.document.byteLength === 0) {
      throw new OcrEngineFailure(
        OcrErrorCode.InvalidRequest,
        'OcrEngineInput document must not be empty',
        false,
      );
    }

    const mimeType = input.mimeType ?? detectMimeType(input.document);
    const ext = resolveExtension(mimeType);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ocr-job-'));
    const inputPath = path.join(tmpDir, `input${ext}`);
    const metaOutPath = path.join(tmpDir, 'result.json');
    const pdfOutPath = path.join(tmpDir, 'archive.pdf');

    try {
      await fs.writeFile(inputPath, Buffer.from(input.document));

      const mode = stringOption(input.options, 'ocr_mode', 'auto').toLowerCase();
      const langs = stringOption(input.options, 'language', 'spa');
      const produceArchive = booleanOption(
        input.options,
        'produce_archive',
        true,
      );

      await trace.getTracer('ocr-worker').startActiveSpan(
        'Scribe.js recognize',
        async (span) => {
          const stopTimer = scribeRecognitionDuration.startTimer();

          try {
            await execFileAsync(
              process.execPath,
              [
                this.runnerPath,
                inputPath,
                metaOutPath,
                pdfOutPath,
                mode,
                langs,
                String(produceArchive),
              ],
              {
                timeout: this.timeoutMs,
                maxBuffer: SCRIBE_MAX_BUFFER,
              },
            );

            stopTimer({ outcome: 'success' });
          } catch (error) {
            stopTimer({ outcome: 'error' });
            span.setStatus({ code: SpanStatusCode.ERROR });
            throw this.mapError(error);
          } finally {
            span.end();
          }
        },
      );

      const metaRaw = await fs.readFile(metaOutPath, 'utf8');
      const meta = JSON.parse(metaRaw) as RunnerMeta;

      let searchablePdf = new Uint8Array();
      if (meta.has_archive) {
        searchablePdf = new Uint8Array(await fs.readFile(pdfOutPath));
      }

      return {
        text: meta.text,
        searchablePdf,
        pageCount: meta.page_count,
        warnings: meta.warnings ?? [],
      };
    } finally {
      await fs
        .rm(tmpDir, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }

  private mapError(error: unknown): OcrEngineFailure {
    if (error instanceof OcrEngineFailure) {
      return error;
    }

    const stderr =
      typeof error === 'object' && error !== null && 'stderr' in error
        ? String((error as { stderr?: unknown }).stderr ?? '')
        : '';
    const baseMessage =
      error instanceof Error ? error.message : String(error);
    const message = (stderr.trim() || baseMessage).trim();
    const lower = message.toLowerCase();

    if (
      typeof error === 'object' &&
      error !== null &&
      'killed' in error &&
      (error as { killed?: unknown }).killed === true
    ) {
      return new OcrEngineFailure(
        OcrErrorCode.OcrTimeout,
        `Scribe.js OCR timed out after ${this.timeoutMs} ms`,
        true,
      );
    }

    if (lower.includes('encrypt') || lower.includes('password')) {
      return new OcrEngineFailure(
        OcrErrorCode.EncryptedPdf,
        `Document is encrypted: ${message}`,
        false,
      );
    }

    if (
      lower.includes('unsupported') ||
      lower.includes('no relevant files')
    ) {
      return new OcrEngineFailure(
        OcrErrorCode.UnsupportedMediaType,
        message,
        false,
      );
    }

    return new OcrEngineFailure(
      OcrErrorCode.Internal,
      `Scribe.js OCR failed: ${message}`,
      true,
    );
  }
}
