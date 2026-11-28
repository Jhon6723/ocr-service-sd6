import { EventEmitter } from 'node:events';
import type * as amqp from 'amqplib';
import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';
import { AMQP_TOPOLOGY } from './amqp-topology';
import { AmqpJobPublisher } from './amqp-job.publisher';

type PublishCallback = (error: unknown) => void;

interface PublishCall {
  exchange: string;
  routingKey: string;
  content: Buffer;
  options: amqp.Options.Publish;
}

interface SendCall {
  queue: string;
  content: Buffer;
  options: amqp.Options.Publish;
}

class FakeConfirmChannel extends EventEmitter {
  readonly publish = jest.fn(
    (
      exchange: string,
      routingKey: string,
      content: Buffer,
      options: amqp.Options.Publish,
      callback: PublishCallback,
    ): boolean => {
      this.publishCalls.push({ exchange, routingKey, content, options });
      this.handleConfirmation(callback);
      return true;
    },
  );
  readonly sendToQueue = jest.fn(
    (
      queue: string,
      content: Buffer,
      options: amqp.Options.Publish,
      callback: PublishCallback,
    ): boolean => {
      this.sendCalls.push({ queue, content, options });
      this.handleConfirmation(callback);
      return true;
    },
  );
  readonly close = jest.fn().mockResolvedValue(undefined);
  readonly publishCalls: PublishCall[] = [];
  readonly sendCalls: SendCall[] = [];
  confirmation: PublishCallback | null = null;
  mode: 'success' | 'error' | 'hold' = 'success';

  confirm(error: unknown = null): void {
    const callback = this.confirmation;

    if (callback === null) {
      throw new Error('No pending confirmation');
    }

    this.confirmation = null;
    callback(error);
  }

  private handleConfirmation(callback: PublishCallback): void {
    if (this.mode === 'hold') {
      this.confirmation = callback;
      return;
    }

    if (this.mode === 'error') {
      callback(new Error('broker rejected the publish'));
      return;
    }

    callback(null);
  }
}

const queuedMessage: JobQueuedMessage = {
  job_id: 'job-1',
  artifact_ref: 'documents/job-1.pdf',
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

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function createPublisher(
  channel = new FakeConfirmChannel(),
  timeoutMs = 1000,
): {
  publisher: AmqpJobPublisher;
  channel: FakeConfirmChannel;
  connection: { close: jest.Mock };
} {
  const connection = { close: jest.fn().mockResolvedValue(undefined) };
  const publisher = new AmqpJobPublisher(
    channel as unknown as amqp.ConfirmChannel,
    connection as unknown as amqp.ChannelModel,
    timeoutMs,
  );

  return { publisher, channel, connection };
}

describe('AmqpJobPublisher', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('publishes attempt 1 to ocr.jobs with the canonical envelope', async () => {
    const { publisher, channel } = createPublisher();

    await publisher.publishJobQueued(queuedMessage, {
      messageId: 'outbox-1',
      attempt: 1,
    });

    expect(channel.publishCalls).toHaveLength(1);
    expect(channel.publishCalls[0]).toMatchObject({
      exchange: AMQP_TOPOLOGY.jobsExchange,
      routingKey: AMQP_TOPOLOGY.jobQueuedRoutingKey,
      options: {
        persistent: true,
        contentType: 'application/json',
        messageId: 'outbox-1',
        correlationId: 'correlation-1',
        headers: { 'x-attempt': 1 },
      },
    });
    expect(
      JSON.parse(channel.publishCalls[0].content.toString()),
    ).toEqual(queuedMessage);
    expect(channel.sendCalls).toHaveLength(0);
  });

  it('publishes attempt > 1 directly to the retry queue', async () => {
    const { publisher, channel } = createPublisher();

    await publisher.publishJobQueued(queuedMessage, {
      messageId: 'outbox-2',
      attempt: 2,
    });

    expect(channel.sendCalls).toHaveLength(1);
    expect(channel.sendCalls[0]).toMatchObject({
      queue: AMQP_TOPOLOGY.retryQueue,
      options: {
        messageId: 'outbox-2',
        headers: { 'x-attempt': 2 },
      },
    });
    expect(channel.publishCalls).toHaveLength(0);
  });

  it('waits for the broker confirmation before resolving', async () => {
    const { publisher, channel } = createPublisher();
    channel.mode = 'hold';
    let resolved = false;
    const publishing = publisher
      .publishJobQueued(queuedMessage, {
        messageId: 'outbox-1',
        attempt: 1,
      })
      .then(() => {
        resolved = true;
      });

    await flush();
    expect(resolved).toBe(false);

    channel.confirm();
    await publishing;
    expect(resolved).toBe(true);
  });

  it('rejects when the broker reports a confirmation error', async () => {
    const { publisher, channel } = createPublisher();
    channel.mode = 'error';

    await expect(
      publisher.publishJobQueued(queuedMessage, {
        messageId: 'outbox-1',
        attempt: 1,
      }),
    ).rejects.toThrow('broker rejected the publish');
  });

  it('rejects when the confirmation timeout expires', async () => {
    jest.useFakeTimers();
    const { publisher, channel } = createPublisher(
      new FakeConfirmChannel(),
      50,
    );
    channel.mode = 'hold';

    const rejection = expect(
      publisher.publishJobQueued(queuedMessage, {
        messageId: 'outbox-1',
        attempt: 1,
      }),
    ).rejects.toThrow(
      'RabbitMQ publish confirmation timed out after 50 ms',
    );

    await jest.advanceTimersByTimeAsync(50);
    await rejection;
  });

  it('publishes OcrCompleted to ocr.events with the v1 envelope and trace context', async () => {
    const { publisher, channel } = createPublisher();
    const traceparent = '00-4895c7385b7b144593b1717420f2edb6-2987cfa25889f737-01';

    await publisher.publishOcrCompleted(completedMessage, {
      messageId: 'outbox-completed',
      traceContext: { traceparent },
    });

    expect(channel.publishCalls).toHaveLength(1);
    expect(channel.publishCalls[0]).toMatchObject({
      exchange: AMQP_TOPOLOGY.eventsExchange,
      routingKey: AMQP_TOPOLOGY.completedRoutingKey,
      options: {
        persistent: true,
        contentType: 'application/json',
        messageId: 'outbox-completed',
        correlationId: 'correlation-1',
        type: 'OcrCompleted',
        headers: {
          'x-schema-version': 1,
          traceparent,
        },
      },
    });
  });

  it('closes the channel and connection exactly once', async () => {
    const { publisher, channel, connection } = createPublisher();

    await publisher.onApplicationShutdown();
    await publisher.onApplicationShutdown();

    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it('lazily establishes a new session after an unexpected connection close', async () => {
    const initialChannel = new FakeConfirmChannel();
    const initialConnection = Object.assign(new EventEmitter(), {
      close: jest.fn().mockResolvedValue(undefined),
    });
    const recoveredChannel = new FakeConfirmChannel();
    const recoveredConnection = Object.assign(new EventEmitter(), {
      close: jest.fn().mockResolvedValue(undefined),
    });
    const reconnectSession = jest.fn().mockResolvedValue({
      channel: recoveredChannel as unknown as amqp.ConfirmChannel,
      connection: recoveredConnection as unknown as amqp.ChannelModel,
    });
    const warnings: string[] = [];

    const publisher = new AmqpJobPublisher(
      initialChannel as unknown as amqp.ConfirmChannel,
      initialConnection as unknown as amqp.ChannelModel,
      1000,
      reconnectSession,
      (warning) => warnings.push(warning),
    );

    initialConnection.emit('error', new Error('Socket closed abruptly'));
    initialConnection.emit('close');

    await publisher.publishJobQueued(queuedMessage, {
      messageId: 'outbox-reconnected',
      attempt: 1,
    });

    expect(reconnectSession).toHaveBeenCalledTimes(1);
    expect(initialChannel.publishCalls).toHaveLength(0);
    expect(recoveredChannel.publishCalls).toHaveLength(1);
    expect(warnings.some((entry) => entry.includes('Socket closed abruptly'))).toBe(
      true,
    );
    expect(
      warnings.some((entry) => entry.includes('closed unexpectedly')),
    ).toBe(true);
  });
});
