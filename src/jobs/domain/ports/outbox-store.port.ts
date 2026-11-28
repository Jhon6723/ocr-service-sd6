import type { JobQueuedMessage } from '../messages/job-queued.message';
import type { OcrCompletedMessage } from '../messages/ocr-completed.message';

export const OUTBOX_STORE = Symbol('OUTBOX_STORE');

export type PendingOutboxMessage =
  | {
      id: string;
      eventType: 'JobQueued';
      payload: JobQueuedMessage;
      attempt: number;
      traceContext?: Record<string, string>;
    }
  | {
      id: string;
      eventType: 'OcrCompleted';
      payload: OcrCompletedMessage;
      traceContext?: Record<string, string>;
    };

export interface PublishPendingBatchOptions {
  limit: number;
  maxAttempts: number;
}

export type PublishPendingMessage = (
  message: PendingOutboxMessage,
) => Promise<void>;

export interface OutboxBatchResult {
  published: number;
  failed: number;
}

export interface OutboxStore {
  publishPendingBatch(
    options: PublishPendingBatchOptions,
    publish: PublishPendingMessage,
  ): Promise<OutboxBatchResult>;
}
