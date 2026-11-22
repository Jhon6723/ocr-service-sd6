import type { OcrJob } from '../../domain/entities/ocr-job';
import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';

function externalReferenceForMessage(job: OcrJob): string {
  return job.externalReference ?? '';
}

export function toJobQueuedMessage(job: OcrJob): JobQueuedMessage {
  if (job.artifactRef === null || job.artifactRef.trim().length === 0) {
    throw new Error('OcrJob artifactRef is required to publish JobQueued');
  }

  return {
    job_id: job.id,
    artifact_ref: job.artifactRef,
    options: job.options,
    external_reference: externalReferenceForMessage(job),
    correlation_id: job.correlationId,
  };
}

function languageForMessage(job: OcrJob): string {
  const language = job.options['language'];

  return typeof language === 'string' && language.trim().length > 0
    ? language
    : 'und';
}

export function toOcrCompletedMessage(job: OcrJob): OcrCompletedMessage {
  if (job.resultRef === null || job.result === null) {
    throw new Error('OcrJob result is required to publish OcrCompleted');
  }

  return {
    job_id: job.id,
    artifact_ref: job.artifactRef ?? '',
    result_ref: job.resultRef,
    options: job.options,
    external_reference: externalReferenceForMessage(job),
    correlation_id: job.correlationId,
    text: job.result.text,
    page_count: job.result.pageCount,
    language: languageForMessage(job),
    created_at: job.createdAt.toISOString(),
    ...(job.metadata !== null ? { metadata: job.metadata } : {}),
  };
}
