import { EventEmitter } from 'node:events';
import type * as amqp from 'amqplib';
import { JobNotFoundError } from '../jobs/application/errors/job-not-found.error';
import { JobNotProcessableError } from '../jobs/application/errors/job-not-processable.error';
import type { ProcessJobResult, ProcessJobUseCase } from '../jobs/application/use-cases/process-job.use-case';
import { JobStatus } from '../jobs/domain/enums/job-status.enum';
import type { AmqpTopologyInitializer } from '../jobs/infrastructure/amqp/amqp-topology.initializer';
import { AMQP_TOPOLOGY } from '../jobs/infrastructure/amqp/amqp-topology';
import { AmqpConsumer } from './amqp-consumer';

class FakeChannel extends EventEmitter {
  readonly prefetch = jest.fn().mockResolvedValue(undefined);
  readonly ack = jest.fn();
  readonly nack = jest.fn();
  readonly sendToQueue = jest.fn().mockReturnValue(true);
  readonly cancel = jest.fn().mockResolvedValue(undefined);
  readonly close = jest.fn().mockResolvedValue(undefined);
  readonly consume = jest.fn(
    async (
      queue: string,
      onMessage: (message: amqp.ConsumeMessage | null) => void,
    ): Promise<amqp.Replies.Consume> => {
      this.consumedQueue = queue;
      this.onMessage = onMessage;
      return { consumerTag: 'consumer-1' };
    },
  );
  consumedQueue: string | null = null;
  onMessage: ((message: amqp.ConsumeMessage | null) => void) | null = null;

  deliver(message: amqp.ConsumeMessage): void {
    if (this.onMessage === null) {
      throw new Error('No consumer registered');
    }

    this.onMessage(message);
  }
}

function createMessage(
  content: unknown = { job_id: 'job-1' },
  properties: Record<string, unknown> = {
    messageId: 'message-1',
    headers: { 'x-attempt': 1 },
  },
): amqp.ConsumeMessage {
  return {
    fields: {
      consumerTag: 'consumer-1',
      deliveryTag: 1,
      redelivered: false,
      exchange: AMQP_TOPOLOGY.jobsExchange,
      routingKey: AMQP_TOPOLOGY.jobQueuedRoutingKey,
    },
    properties,
    content: Buffer.from(JSON.stringify(content)),
  } as unknown as amqp.ConsumeMessage;
}

function result(outcome: ProcessJobResult['outcome']): ProcessJobResult {
  return {
    jobId: 'job-1',
    status: JobStatus.Processing,
    outcome,
    resultRef: null,
  };
}

function createConsumer(): {
  consumer: AmqpConsumer;
  channel: FakeChannel;
  execute: jest.Mock;
  connection: { close: jest.Mock };
  initializer: { setupTopology: jest.Mock };
} {
  const execute = jest.fn();
  const initializer = {
    setupTopology: jest.fn().mockResolvedValue(undefined),
  };
  const connection = Object.assign(new EventEmitter(), {
    close: jest.fn().mockResolvedValue(undefined),
  });
  const channel = new FakeChannel();
  const consumer = new AmqpConsumer(
    channel as unknown as amqp.Channel,
    { execute } as unknown as ProcessJobUseCase,
    initializer as unknown as AmqpTopologyInitializer,
    connection as unknown as amqp.ChannelModel,
  );

  return { consumer, channel, execute, connection, initializer };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('AmqpConsumer', () => {
  it('consumes from ocr.jobs.queue and acknowledges success', async () => {
    const { consumer, channel, execute, initializer } = createConsumer();
    execute.mockResolvedValue(result('succeeded'));

    await consumer.onModuleInit();
    channel.deliver(
      createMessage(undefined, {
        messageId: 'message-1',
        headers: { 'x-attempt': 3 },
      }),
    );
    await flush();

    expect(initializer.setupTopology).toHaveBeenCalledTimes(1);
    expect(channel.consumedQueue).toBe(AMQP_TOPOLOGY.jobsQueue);
    expect(channel.prefetch).toHaveBeenCalledWith(1);
    expect(execute).toHaveBeenCalledWith({
      jobId: 'job-1',
      attempt: 3,
      messageId: 'message-1',
    });
    expect(channel.ack).toHaveBeenCalledTimes(1);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('defaults x-attempt to 1 when the header is absent', async () => {
    const { consumer, channel, execute } = createConsumer();
    execute.mockResolvedValue(result('already_succeeded'));
    await consumer.startConsuming();

    channel.deliver(
      createMessage(undefined, { messageId: 'message-1' }),
    );
    await flush();

    expect(execute).toHaveBeenCalledWith({
      jobId: 'job-1',
      attempt: 1,
      messageId: 'message-1',
    });
    expect(channel.ack).toHaveBeenCalledTimes(1);
  });

  it.each(['duplicate', 'retry'] as const)(
    'acknowledges %s outcomes',
    async (outcome) => {
      const { consumer, channel, execute } = createConsumer();
      execute.mockResolvedValue(result(outcome));
      await consumer.startConsuming();

      channel.deliver(createMessage());
      await flush();

      expect(channel.ack).toHaveBeenCalledTimes(1);
      expect(channel.nack).not.toHaveBeenCalled();
    },
  );

  it.each(['failed', 'dead_lettered'] as const)(
    'nacks %s outcomes without requeue',
    async (outcome) => {
      const { consumer, channel, execute } = createConsumer();
      execute.mockResolvedValue(result(outcome));
      await consumer.startConsuming();

      const message = createMessage();
      channel.deliver(message);
      await flush();

      expect(channel.nack).toHaveBeenCalledWith(message, false, false);
      expect(channel.ack).not.toHaveBeenCalled();
    },
  );

  it('nacks and skips execution when messageId is missing', async () => {
    const { consumer, channel, execute } = createConsumer();
    await consumer.startConsuming();

    const message = createMessage(undefined, {
      headers: { 'x-attempt': 1 },
    });
    channel.deliver(message);
    await flush();

    expect(execute).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });

  it('nacks and skips execution when x-attempt is invalid', async () => {
    const { consumer, channel, execute } = createConsumer();
    await consumer.startConsuming();

    const message = createMessage(undefined, {
      messageId: 'message-1',
      headers: { 'x-attempt': 0 },
    });
    channel.deliver(message);
    await flush();

    expect(execute).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });

  it('dead-letters malformed JSON bodies without executing', async () => {
    const { consumer, channel, execute } = createConsumer();
    await consumer.startConsuming();

    const message = createMessage();
    message.content = Buffer.from('not-json');
    channel.deliver(message);
    await flush();

    expect(execute).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(message, false, false);
  });

  it.each([
    new JobNotFoundError('job-1'),
    new JobNotProcessableError('job-1', JobStatus.DeadLettered),
  ])(
    'dead-letters domain errors from the use case: %s',
    async (rejection) => {
      const { consumer, channel, execute } = createConsumer();
      execute.mockRejectedValue(rejection);
      await consumer.startConsuming();

      const message = createMessage();
      channel.deliver(message);
      await flush();

      expect(channel.nack).toHaveBeenCalledWith(message, false, false);
      expect(channel.ack).not.toHaveBeenCalled();
    },
  );

  it('sends the message to the retry queue when the use case fails unexpectedly', async () => {
    const { consumer, channel, execute } = createConsumer();
    execute.mockRejectedValue(new Error('connection to PostgreSQL failed'));
    await consumer.startConsuming();

    const message = createMessage(undefined, {
      messageId: 'message-1',
      correlationId: 'correlation-1',
      headers: { 'x-attempt': 2 },
    });
    channel.deliver(message);
    await flush();

    expect(channel.sendToQueue).toHaveBeenCalledWith(
      AMQP_TOPOLOGY.retryQueue,
      message.content,
      expect.objectContaining({
        persistent: true,
        messageId: 'message-1',
        correlationId: 'correlation-1',
        headers: { 'x-attempt': 2 },
      }),
    );
    expect(channel.ack).toHaveBeenCalledWith(message);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('leaves the message unacked when the retry republish fails', async () => {
    const { consumer, channel, execute } = createConsumer();
    execute.mockRejectedValue(new Error('database is unreachable'));
    channel.sendToQueue.mockImplementation(() => {
      throw new Error('channel is closed');
    });
    await consumer.startConsuming();

    channel.deliver(createMessage());
    await flush();

    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('cancels the consumer, waits for the in-flight job and closes AMQP', async () => {
    const { consumer, channel, execute, connection } = createConsumer();
    let release!: () => void;
    const processing = new Promise<ProcessJobResult>((resolve) => {
      release = () => resolve(result('succeeded'));
    });
    execute.mockReturnValue(processing);
    await consumer.startConsuming();

    channel.deliver(createMessage());
    await flush();
    expect(execute).toHaveBeenCalledTimes(1);

    const shuttingDown = consumer.onApplicationShutdown();
    await flush();
    expect(channel.cancel).toHaveBeenCalledWith('consumer-1');
    expect(channel.close).not.toHaveBeenCalled();

    release();
    await shuttingDown;

    expect(channel.ack).toHaveBeenCalledTimes(1);
    expect(channel.close).toHaveBeenCalledTimes(1);
    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it('drains the in-flight job before notifying an unexpected AMQP disconnect', async () => {
    const { consumer, channel, execute, connection } = createConsumer();
    let release!: () => void;
    const processing = new Promise<ProcessJobResult>((resolve) => {
      release = () => resolve(result('succeeded'));
    });
    execute.mockReturnValue(processing);
    channel.ack.mockImplementation(() => {
      throw new Error('Channel closed');
    });

    const onDisconnect = jest.fn();
    consumer.onUnexpectedDisconnect(onDisconnect);
    await consumer.onModuleInit();

    channel.deliver(createMessage());
    await flush();

    (connection as unknown as EventEmitter).emit(
      'error',
      new Error('Connection reset by peer'),
    );
    (connection as unknown as EventEmitter).emit('close');
    await flush();
    expect(onDisconnect).not.toHaveBeenCalled();

    release();
    await processing;
    await flush();

    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(channel.sendToQueue).not.toHaveBeenCalled();
  });

  it('does not trigger unexpected disconnect callback during graceful shutdown', async () => {
    const { consumer, connection } = createConsumer();
    const onDisconnect = jest.fn();
    consumer.onUnexpectedDisconnect(onDisconnect);
    await consumer.onModuleInit();

    await consumer.onApplicationShutdown();
    (connection as unknown as EventEmitter).emit('close');
    await flush();

    expect(onDisconnect).not.toHaveBeenCalled();
  });
});
