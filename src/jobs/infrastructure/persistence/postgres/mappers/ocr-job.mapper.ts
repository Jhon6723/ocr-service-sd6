import { OcrJob } from '../../../../domain/entities/ocr-job';
import type { OcrErrorCode } from '../../../../domain/enums/ocr-error-code.enum';
import type { JobStatus } from '../../../../domain/enums/job-status.enum';
import { OcrJobEntity } from '../entities/ocr-job.entity';

export function toOcrJobPersistence(job: OcrJob): OcrJobEntity {
  if (job.artifactRef === null) {
    throw new Error('OcrJob artifactRef is required for persistence');
  }

  const result = job.result;

  return {
    id: job.id,
    artifactRef: job.artifactRef,
    resultRef: job.resultRef,
    resultText: result?.text ?? null,
    resultPageCount: result?.pageCount ?? null,
    resultWarnings: result ? [...result.warnings] : null,
    errorMessage: job.errorMessage,
    status: job.status,
    attempts: job.attempts,
    errorCode: job.errorCode,
    options: job.options as Record<string, unknown>,
    metadata: job.metadata as Record<string, unknown> | null,
    externalReference: job.externalReference,
    correlationId: job.correlationId,
    heartbeatAt: job.heartbeatAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export function toOcrJob(row: OcrJobEntity): OcrJob {
  const result =
    row.resultRef !== null &&
    row.resultText !== null &&
    row.resultPageCount !== null &&
    row.resultWarnings !== null
      ? {
          resultRef: row.resultRef,
          text: row.resultText,
          pageCount: row.resultPageCount,
          warnings: row.resultWarnings,
        }
      : null;

  return OcrJob.restore({
    id: row.id,
    status: row.status as JobStatus,
    attempts: row.attempts,
    artifactRef: row.artifactRef,
    resultRef: row.resultRef,
    result,
    errorCode: row.errorCode as OcrErrorCode | null,
    errorMessage: row.errorMessage,
    options: row.options,
    metadata: row.metadata,
    externalReference: row.externalReference,
    correlationId: row.correlationId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    heartbeatAt: row.heartbeatAt,
  });
}
