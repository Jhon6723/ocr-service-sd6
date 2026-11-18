import type { OcrJob } from '../entities/ocr-job';
import type { JobQueuedMessage } from '../messages/job-queued.message';
import type { OcrCompletedMessage } from '../messages/ocr-completed.message';

export const JOB_REPOSITORY = Symbol('JOB_REPOSITORY');

export type OutboxEvent =
  | { eventType: 'JobQueued'; payload: JobQueuedMessage }
  | { eventType: 'OcrCompleted'; payload: OcrCompletedMessage };

export interface ProcessCommit {
  job: OcrJob;
  messageId: string;
  outbox: OutboxEvent | null;
}

export interface JobRepository {
  findById(id: string): Promise<OcrJob | null>;
  save(job: OcrJob): Promise<void>;
  createWithOutbox(job: OcrJob, outbox: OutboxEvent): Promise<void>;
  isProcessed(messageId: string): Promise<boolean>;
  commitProcessed(commit: ProcessCommit): Promise<'applied' | 'duplicate'>;
}
