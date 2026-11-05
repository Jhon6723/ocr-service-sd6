import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PocConfig } from '../config';
import { POC_CONFIG } from '../config.provider';
import { OCR_ENGINE, OcrEngine, OcrEngineFailure } from './ocr.engine';
import {
    CreateJobRequest,
    JobStatus,
    OcrErrorCode,
    OcrJob,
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
 * In-memory job store that delegates recognition to the injected OcrEngine
 * port (ScribeOcrEngine by default, or MockOcrEngine when OCR_ENGINE=mock).
 */
@Injectable()
export class OcrStore {
  private readonly jobs = new Map<string, OcrJob>();

  constructor(
    @Inject(POC_CONFIG) private readonly config: PocConfig,
    @Inject(OCR_ENGINE) private readonly engine: OcrEngine,
  ) {}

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
    job.status = JobStatus.Processing;
    setImmediate(() => {
      void this.runJob(job);
    });
  }

  private async runJob(job: OcrJob): Promise<void> {
    const simulatedError = this.resolveSimulatedError(job);
    if (simulatedError) {
      job.updatedAt = new Date().toISOString();
      job.status = JobStatus.Failed;
      job.errorCode = simulatedError.code;
      job.errorMessage = simulatedError.message;
      return;
    }

    try {
      const result = await this.engine.recognize(job);
      job.updatedAt = new Date().toISOString();
      job.status = JobStatus.Succeeded;
      job.result = result;
    } catch (err) {
      job.updatedAt = new Date().toISOString();
      job.status = JobStatus.Failed;
      if (err instanceof OcrEngineFailure) {
        job.errorCode = err.code;
        job.errorMessage = err.message;
      } else {
        job.errorCode = OcrErrorCode.Internal;
        job.errorMessage = err instanceof Error ? err.message : String(err);
      }
    }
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
}
