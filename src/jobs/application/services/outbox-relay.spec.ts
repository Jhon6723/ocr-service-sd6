import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';
import type {
  JobPublisher,
  PublishJobQueuedOptions,
  PublishOcrCompletedOptions,
} from '../../domain/ports/job-publisher.port';
import type {
  OutboxBatchResult,
  OutboxStore,
  PendingOutboxMessage,
  PublishPendingBatchOptions,
  PublishPendingMessage,
} from '../../domain/ports/outbox-store.port';
import { OutboxRelay } from './outbox-relay';

const config = {
  pollIntervalMs: 1000,
  batchSize: 10,
  maxAttempts: 5,
};

const queuedMessage: JobQueuedMessage = {
  job_id: 'job-1',
  artifact_ref: 'documents/relay.pdf',
  options: {},
  external_reference: 'external-1',
  correlation_id: 'correlation-1',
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

class RecordingPublisher implements JobPublisher {
  readonly queued: Array<{
    message: JobQueuedMessage;
    options: PublishJobQueuedOptions;
  }> = [];
  readonly completed: Array<{
    message: OcrCompletedMessage;
    options: PublishOcrCompletedOptions;
  }> = [];

  async publishJobQueued(
    message: JobQueuedMessage,
    options: PublishJobQueuedOptions,
  ): Promise<void> {
    this.queued.push({ message, options });
  }

  async publishOcrCompleted(
    message: OcrCompletedMessage,
    options: PublishOcrCompletedOptions,
  ): Promise<void> {
    this.completed.push({ message, options });
  }
}

function storeWithMessages(
  messages: readonly PendingOutboxMessage[],
): OutboxStore {
  return {
    publishPendingBatch: jest.fn(
      async (
        options: PublishPendingBatchOptions,
        publish: PublishPendingMessage,
      ): Promise<OutboxBatchResult> => {
        expect(options).toEqual({
          limit: config.batchSize,
          maxAttempts: config.maxAttempts,
        });

        for (const message of messages) {
          await publish(message);
        }

        return { published: messages.length, failed: 0 };
      },
    ),
  };
}

describe('OutboxRelay', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('maps outbox rows to job messages with messageId and attempt', async () => {
    const publisher = new RecordingPublisher();
    const store = storeWithMessages([
      {
        id: 'outbox-queued',
        eventType: 'JobQueued',
        payload: queuedMessage,
        attempt: 2,
      },
      {
        id: 'outbox-completed',
        eventType: 'OcrCompleted',
        payload: completedMessage,
      },
    ]);
    const relay = new OutboxRelay(store, publisher, config);

    await expect(relay.runOnce()).resolves.toEqual({
      published: 2,
      failed: 0,
    });
    expect(publisher.queued).toEqual([
      {
        message: queuedMessage,
        options: { messageId: 'outbox-queued', attempt: 2 },
      },
    ]);
    expect(publisher.completed).toEqual([
      {
        message: completedMessage,
        options: { messageId: 'outbox-completed' },
      },
    ]);
  });

  it('clears the polling timer on stop before the first tick', async () => {
    jest.useFakeTimers();

    const relay = new OutboxRelay(
      storeWithMessages([]),
      new RecordingPublisher(),
      config,
    );

    relay.start();
    expect(jest.getTimerCount()).toBe(1);

    await relay.stop();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('waits for the in-flight batch and does not schedule another one', async () => {
    jest.useFakeTimers();

    let releaseBatch!: () => void;
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve;
    });
    let calls = 0;
    const store: OutboxStore = {
      publishPendingBatch: jest.fn(async () => {
        calls += 1;
        await batchGate;
        return { published: 0, failed: 0 };
      }),
    };
    const relay = new OutboxRelay(store, new RecordingPublisher(), config);

    relay.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(store.publishPendingBatch).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(config.pollIntervalMs * 2);
    expect(store.publishPendingBatch).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopPromise = relay.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(jest.getTimerCount()).toBe(0);

    releaseBatch();
    await stopPromise;

    expect(stopped).toBe(true);
    expect(calls).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});
