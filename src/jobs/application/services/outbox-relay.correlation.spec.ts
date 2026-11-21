import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';
import type { JobPublisher } from '../../domain/ports/job-publisher.port';
import type {
  OutboxStore,
  PendingOutboxMessage,
  PublishPendingBatchOptions,
  PublishPendingMessage,
} from '../../domain/ports/outbox-store.port';
import { getLogContext } from '../../../shared/logging/log-context';
import type { LogContext } from '../../../shared/logging/log-context';
import { OutboxRelay } from './outbox-relay';

const message: JobQueuedMessage = {
  job_id: 'job-1',
  artifact_ref: 'documents/sample.pdf',
  options: {},
  external_reference: 'external-1',
  correlation_id: 'correlation-1',
};

const pending: PendingOutboxMessage = {
  id: 'outbox-1',
  eventType: 'JobQueued',
  payload: message,
  attempt: 1,
};

const completedMessage: OcrCompletedMessage = {
  job_id: 'job-1',
  artifact_ref: 'inbox/job-1.pdf',
  result_ref: 'results/job-1.pdf',
  options: {},
  external_reference: 'external-1',
  correlation_id: 'correlation-1',
  text: 'recognized text',
  page_count: 2,
  language: 'spa',
};

const completedPending: PendingOutboxMessage = {
  id: 'outbox-2',
  eventType: 'OcrCompleted',
  payload: completedMessage,
};

const silentPublisher: JobPublisher = {
  publishJobQueued: async () => undefined,
  publishOcrCompleted: async () => undefined,
};

function storeFor(message: PendingOutboxMessage): OutboxStore {
  return {
    publishPendingBatch: jest.fn(
      async (
        _options: PublishPendingBatchOptions,
        publish: PublishPendingMessage,
      ) => {
        void _options;
        await publish(message);
        return { published: 1, failed: 0 };
      },
    ),
  };
}

describe('OutboxRelay correlation propagation', () => {
  it.each([
    ['JobQueued', pending, 'outbox-1'],
    ['OcrCompleted', completedPending, 'outbox-2'],
  ] as const)(
    'publishes %s inside its correlation context',
    async (eventType, outboxMessage, outboxId) => {
      const contexts: Array<LogContext | undefined> = [];
      const logger = {
        log: jest.fn(() => {
          contexts.push(getLogContext());
        }),
        error: jest.fn(),
      };
      const relay = new OutboxRelay(
        storeFor(outboxMessage),
        silentPublisher,
        { pollIntervalMs: 1000, batchSize: 10, maxAttempts: 5 },
        logger,
      );

      await expect(relay.runOnce()).resolves.toEqual({
        published: 1,
        failed: 0,
      });

      expect(logger.log).toHaveBeenCalledWith(
        `Outbox message ${outboxId} (${eventType}) published`,
        'OutboxRelay',
      );
      expect(contexts[0]).toEqual({
        correlationId: 'correlation-1',
        jobId: 'job-1',
      });
      expect(logger.error).not.toHaveBeenCalled();
    },
  );
});
