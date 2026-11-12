import type { JobPublisher } from '../../domain/ports/job-publisher.port';
import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';

export interface PublishedJobMessage {
  message: JobQueuedMessage;
  attempt: number;
}

export interface PublishedOcrCompletedMessage {
  message: OcrCompletedMessage;
}

export class InMemoryJobPublisher implements JobPublisher {
  readonly queued: PublishedJobMessage[] = [];
  readonly retries: PublishedJobMessage[] = [];
  readonly completed: PublishedOcrCompletedMessage[] = [];

  async publishJobQueued(
    message: JobQueuedMessage,
    attempt: number,
  ): Promise<void> {
    this.queued.push({ message, attempt });
  }

  async publishJobRetry(
    message: JobQueuedMessage,
    attempt: number,
  ): Promise<void> {
    this.retries.push({ message, attempt });
  }

  async publishOcrCompleted(message: OcrCompletedMessage): Promise<void> {
    this.completed.push({ message });
  }
}
