import type {
  JobPublisher,
  PublishJobQueuedOptions,
  PublishOcrCompletedOptions,
} from '../../domain/ports/job-publisher.port';
import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';

export interface PublishedJobMessage {
  message: JobQueuedMessage;
  messageId: string;
  attempt: number;
}

export interface PublishedOcrCompletedMessage {
  message: OcrCompletedMessage;
  messageId: string;
}

export class InMemoryJobPublisher implements JobPublisher {
  readonly queued: PublishedJobMessage[] = [];
  readonly completed: PublishedOcrCompletedMessage[] = [];

  async publishJobQueued(
    message: JobQueuedMessage,
    options: PublishJobQueuedOptions,
  ): Promise<void> {
    this.queued.push({
      message,
      messageId: options.messageId,
      attempt: options.attempt,
    });
  }

  async publishOcrCompleted(
    message: OcrCompletedMessage,
    options: PublishOcrCompletedOptions,
  ): Promise<void> {
    this.completed.push({ message, messageId: options.messageId });
  }
}
