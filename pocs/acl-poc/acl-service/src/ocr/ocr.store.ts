import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PocConfig } from '../config';
import { POC_CONFIG } from '../config.provider';
import {
    CreateJobRequest,
    JobStatus,
    OcrErrorCode,
    OcrJob,
    OcrJobResult,
} from './ocr.types';

const SUPPORTED_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/tiff',
  'image/bmp',
  'image/gif',
  'image/webp',
]);

export class JobRejectedError extends Error {
  constructor(
    public readonly code: OcrErrorCode,
    message: string,
    public readonly httpStatus: number,
  ) {
    super(message);
  }
}

/**
 * In-memory job store + simulated OCR engine.
 *
 * It does NOT perform OCR: after a configurable delay it produces a canned,
 * deterministic result so the PoC can validate contracts, polling and error
 * translation without a real engine. The real service would persist jobs in
 * PostgreSQL (ADR-0002) and dispatch to workers over RabbitMQ (ADR-0006).
 */
@Injectable()
export class OcrStore {
  private readonly jobs = new Map<string, OcrJob>();

  constructor(@Inject(POC_CONFIG) private readonly config: PocConfig) {}

  createJob(request: CreateJobRequest): OcrJob {
    if (!SUPPORTED_MIME_TYPES.has(request.mime_type)) {
      throw new JobRejectedError(
        OcrErrorCode.UnsupportedMediaType,
        `Unsupported media type: ${request.mime_type}`,
        422,
      );
    }
    const content = Buffer.from(request.content_base64 ?? '', 'base64');
    if (content.length === 0) {
      throw new JobRejectedError(
        OcrErrorCode.Internal,
        'Empty or invalid document payload',
        400,
      );
    }
    if (content.length > this.config.ocrMaxFileBytes) {
      throw new JobRejectedError(
        OcrErrorCode.FileTooLarge,
        `Document exceeds ${this.config.ocrMaxFileBytes} bytes`,
        413,
      );
    }

    const now = new Date().toISOString();
    const job: OcrJob = {
      id: randomUUID(),
      status: JobStatus.Queued,
      filename: request.filename,
      mimeType: request.mime_type,
      options: request.options ?? {},
      contentBase64: request.content_base64,
      errorCode: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      result: null,
    };
    this.jobs.set(job.id, job);
    this.schedule(job);
    return job;
  }

  getJob(id: string): OcrJob | undefined {
    return this.jobs.get(id);
  }

  private schedule(job: OcrJob): void {
    const delay =
      job.options.simulate_delay_ms ?? this.config.ocrMockDelayMs;
    job.status = JobStatus.Processing;
    setTimeout(() => this.finish(job), delay).unref();
  }

  private finish(job: OcrJob): void {
    job.updatedAt = new Date().toISOString();
    const simulatedError = this.resolveSimulatedError(job);
    if (simulatedError) {
      job.status = JobStatus.Failed;
      job.errorCode = simulatedError.code;
      job.errorMessage = simulatedError.message;
      return;
    }
    job.status = JobStatus.Succeeded;
    job.result = this.mockResult(job);
  }

  private resolveSimulatedError(
    job: OcrJob,
  ): { code: OcrErrorCode; message: string } | null {
    const requested = job.options.simulate_error?.toUpperCase();
    const name = job.filename.toLowerCase();
    if (
      requested &&
      (Object.values(OcrErrorCode) as string[]).includes(requested)
    ) {
      return { code: requested as OcrErrorCode, message: `Simulated ${requested}` };
    }
    if (name.includes('encrypted')) {
      return {
        code: OcrErrorCode.EncryptedPdf,
        message: 'Document is encrypted and no password was provided',
      };
    }
    if (name.includes('fail')) {
      return {
        code: OcrErrorCode.Internal,
        message: 'Simulated engine failure',
      };
    }
    return null;
  }

  private mockResult(job: OcrJob): OcrJobResult {
    const text = [
      `[MOCK OCR] Extracted text for "${job.filename}".`,
      `Simulated engine output — no real OCR was performed.`,
      `mime_type=${job.mimeType} mode=${job.options.ocr_mode ?? 'auto'} language=${job.options.language ?? 'spa'}`,
    ].join('\n');
    const produceArchive = job.options.produce_archive !== false;
    const artifacts: OcrJobResult['artifacts'] = [
      { kind: 'sidecar_text', content_base64: Buffer.from(text).toString('base64') },
    ];
    if (produceArchive) {
      // Minimal valid PDF stub standing in for the searchable archive copy.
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
