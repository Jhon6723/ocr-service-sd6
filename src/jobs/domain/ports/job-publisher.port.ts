import type { JobQueuedMessage } from '../messages/job-queued.message';
import type { OcrCompletedMessage } from '../messages/ocr-completed.message';

export const JOB_PUBLISHER = Symbol('JOB_PUBLISHER');

export interface PublishJobQueuedOptions {
  messageId: string;
  attempt: number;
  traceContext?: Record<string, string>;
}

export interface PublishOcrCompletedOptions {
  messageId: string;
  traceContext?: Record<string, string>;
}

export interface JobPublisher {
  publishJobQueued(
    message: JobQueuedMessage,
    options: PublishJobQueuedOptions,
  ): Promise<void>;
  publishOcrCompleted(
    message: OcrCompletedMessage,
    options: PublishOcrCompletedOptions,
  ): Promise<void>;
}
