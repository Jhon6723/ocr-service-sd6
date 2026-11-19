import { Logger } from '@nestjs/common';
import type * as amqp from 'amqplib';
import type {
  ProcessJobResult,
  ProcessJobUseCase,
} from '../jobs/application/use-cases/process-job.use-case';
import { JobStatus } from '../jobs/domain/enums/job-status.enum';
import type { AmqpTopologyInitializer } from '../jobs/infrastructure/amqp/amqp-topology.initializer';
import { AMQP_TOPOLOGY } from '../jobs/infrastructure/amqp/amqp-topology';
import { getLogContext } from '../shared/logging/log-context';
import type { LogContext } from '../shared/logging/log-context';
import { AmqpConsumer } from './amqp-consumer';

class FakeChannel {
  readonly prefetch = jest.fn().mockResolvedValue(undefined);
  readonly ack = jest.fn();
  readonly nack = jest.fn();
  readonly consume = jest.fn(
    async (
      _queue: string,
      onMessage: (message: amqp.ConsumeMessage | null) => void,
    ): Promise<amqp.Replies.Consume> => {
      this.onMessage = onMessage;
      return { consumerTag: 'consumer-1' };
    },
  );
  onMessage: ((message: amqp.ConsumeMessage | null) => void) | null = null;

  deliver(message: amqp.ConsumeMessage): void {
    if (this.onMessage === null) {
      throw new Error('No consumer registered');
    }

    this.onMessage(message);
  }
}

function createMessage(
  content: unknown,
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

function result(): ProcessJobResult {
  return {
    jobId: 'job-1',
    status: JobStatus.Processing,
    outcome: 'succeeded',
    resultRef: null,
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('AmqpConsumer correlation propagation', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('runs the job inside the message correlation context', async () => {
    const seen: Array<LogContext | undefined> = [];
    const execute = jest.fn(async () => {
      seen.push(getLogContext());
      return result();
    });
    const channel = new FakeChannel();
    const consumer = new AmqpConsumer(
      channel as unknown as amqp.Channel,
      { execute } as unknown as ProcessJobUseCase,
      { setupTopology: jest.fn() } as unknown as AmqpTopologyInitializer,
    );

    await consumer.startConsuming();
    channel.deliver(
      createMessage({ job_id: 'job-1', correlation_id: 'correlation-1' }),
    );
    await flush();

    expect(execute).toHaveBeenCalledWith({
      jobId: 'job-1',
      attempt: 1,
      messageId: 'message-1',
    });
    expect(seen[0]).toEqual({
      correlationId: 'correlation-1',
      jobId: 'job-1',
    });
  });

  it('generates a correlation id when the message does not carry one', async () => {
    const seen: Array<LogContext | undefined> = [];
    const execute = jest.fn(async () => {
      seen.push(getLogContext());
      return result();
    });
    const channel = new FakeChannel();
    const consumer = new AmqpConsumer(
      channel as unknown as amqp.Channel,
      { execute } as unknown as ProcessJobUseCase,
      { setupTopology: jest.fn() } as unknown as AmqpTopologyInitializer,
    );

    await consumer.startConsuming();
    channel.deliver(createMessage({ job_id: 'job-1' }));
    await flush();

    expect(seen[0]?.jobId).toBe('job-1');
    expect(seen[0]?.correlationId).toEqual(expect.any(String));
    expect(seen[0]?.correlationId?.length).toBeGreaterThan(0);
  });
});
