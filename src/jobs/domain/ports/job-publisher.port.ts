import type { JobQueuedMessage } from '../messages/job-queued.message';
import type { OcrCompletedMessage } from '../messages/ocr-completed.message';

export const JOB_PUBLISHER = Symbol('JOB_PUBLISHER');

export interface JobPublisher {
  publishJobQueued(message: JobQueuedMessage, attempt: number): Promise<void>;
  publishJobRetry(message: JobQueuedMessage, attempt: number): Promise<void>;
  publishOcrCompleted(message: OcrCompletedMessage): Promise<void>;
}
