import { OcrJob } from '../../../../domain/entities/ocr-job';
import type { OcrErrorCode } from '../../../../domain/enums/ocr-error-code.enum';
import type { JobStatus } from '../../../../domain/enums/job-status.enum';
import { OcrJobEntity } from '../entities/ocr-job.entity';

export function toOcrJobPersistence(job: OcrJob): OcrJobEntity {
  if (job.artifactRef === null) {
    throw new Error('OcrJob artifactRef is required for persistence');
  }

  return {
    id: job.id,
    artifactRef: job.artifactRef,
    resultRef: job.resultRef,
    status: job.status,
    attempts: job.attempts,
    errorCode: job.errorCode,
    options: job.options as Record<string, unknown>,
    externalReference: job.externalReference,
    correlationId: job.correlationId,
    heartbeatAt: job.heartbeatAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export function toOcrJob(row: OcrJobEntity): OcrJob {
  return OcrJob.restore({
    id: row.id,
    status: row.status as JobStatus,
    attempts: row.attempts,
    artifactRef: row.artifactRef,
    resultRef: row.resultRef,
    result: null,
    errorCode: row.errorCode as OcrErrorCode | null,
    errorMessage: null,
    options: row.options,
    externalReference: row.externalReference,
    correlationId: row.correlationId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    heartbeatAt: row.heartbeatAt,
  });
}
