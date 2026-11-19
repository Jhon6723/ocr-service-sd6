import type { GetMessage } from 'amqplib';
import { AMQP_TOPOLOGY } from '../jobs/infrastructure/amqp/amqp-topology';
import {
  DlqRedrive,
  peekDlqMessages,
  redriveDlqMessages,
} from './dlq-redrive';

function dlqMessage(
  content: unknown,
  properties: Record<string, unknown> = {},
): GetMessage {
  return {
    fields: {
      consumerTag: '',
      deliveryTag: 1,
      redelivered: false,
      exchange: AMQP_TOPOLOGY.deadLetterExchange,
      routingKey: AMQP_TOPOLOGY.deadLetterRoutingKey,
      messageCount: 1,
    },
    properties: {
      contentType: 'application/json',
      ...properties,
    },
    content: Buffer.from(JSON.stringify(content)),
  } as unknown as GetMessage;
}

class FakeChannel {
  messages: GetMessage[] = [];
  readonly ack = jest.fn();
  readonly nack = jest.fn();
  readonly get = jest.fn(async () => this.messages.shift() ?? false);
  readonly sendToQueue = jest.fn(
    (_queue: string, _content: Buffer, _options: unknown, callback: (error?: unknown) => void) => {
      callback();
      return true;
    },
  );
}

describe('peekDlqMessages', () => {
  it('returns an empty list when the DLQ is empty', async () => {
    const channel = new FakeChannel();

    await expect(peekDlqMessages(channel as never, 10)).resolves.toEqual([]);
    expect(channel.nack).not.toHaveBeenCalled();
  });

  it('inspects messages and requeues them in reverse order', async () => {
    const channel = new FakeChannel();
    const first = dlqMessage(
      { job_id: 'job-1' },
      { messageId: 'message-1', headers: { 'x-attempt': 2 } },
    );
    const second = dlqMessage('not-json', { messageId: 'message-2' });
    channel.messages = [first, second];

    const infos = await peekDlqMessages(channel as never, 10);

    expect(infos).toEqual([
      {
        messageId: 'message-1',
        jobId: 'job-1',
        attempt: 2,
        redelivered: false,
        routingKey: AMQP_TOPOLOGY.deadLetterRoutingKey,
      },
      {
        messageId: 'message-2',
        jobId: null,
        attempt: 1,
        redelivered: false,
        routingKey: AMQP_TOPOLOGY.deadLetterRoutingKey,
      },
    ]);
    expect(channel.nack).toHaveBeenNthCalledWith(1, second, false, true);
    expect(channel.nack).toHaveBeenNthCalledWith(2, first, false, true);
    expect(channel.ack).not.toHaveBeenCalled();
  });

  it('stops at the limit and leaves remaining messages untouched', async () => {
    const channel = new FakeChannel();
    channel.messages = [
      dlqMessage({ job_id: 'job-1' }, { messageId: 'message-1' }),
      dlqMessage({ job_id: 'job-2' }, { messageId: 'message-2' }),
      dlqMessage({ job_id: 'job-3' }, { messageId: 'message-3' }),
    ];

    const infos = await peekDlqMessages(channel as never, 2);

    expect(infos).toHaveLength(2);
    expect(infos.map((info) => info.messageId)).toEqual([
      'message-1',
      'message-2',
    ]);
    expect(channel.messages).toHaveLength(1);
  });
});

describe('redriveDlqMessages', () => {
  it('moves messages to the retry queue preserving identifiers and acks', async () => {
    const channel = new FakeChannel();
    const first = dlqMessage(
      { job_id: 'job-1' },
      {
        messageId: 'message-1',
        correlationId: 'correlation-1',
        headers: { 'x-attempt': 3 },
      },
    );
    const second = dlqMessage({ job_id: 'job-2' }, { messageId: 'message-2' });
    channel.messages = [first, second];

    const moved = await redriveDlqMessages(channel as never, 10);

    expect(channel.sendToQueue).toHaveBeenCalledTimes(2);
    expect(channel.sendToQueue).toHaveBeenNthCalledWith(
      1,
      AMQP_TOPOLOGY.retryQueue,
      first.content,
      expect.objectContaining({
        persistent: true,
        messageId: 'message-1',
        correlationId: 'correlation-1',
        headers: { 'x-attempt': 3 },
      }),
      expect.any(Function),
    );
    expect(channel.ack).toHaveBeenNthCalledWith(1, first);
    expect(channel.ack).toHaveBeenNthCalledWith(2, second);
    expect(moved.map((info) => info.jobId)).toEqual(['job-1', 'job-2']);
  });

  it('stops when the DLQ is drained before the limit', async () => {
    const channel = new FakeChannel();
    channel.messages = [dlqMessage({ job_id: 'job-1' }, { messageId: 'm-1' })];

    const moved = await redriveDlqMessages(channel as never, 100);

    expect(moved).toHaveLength(1);
    expect(channel.sendToQueue).toHaveBeenCalledTimes(1);
  });
});

describe('DlqRedrive', () => {
  const originalUrl = process.env.RABBITMQ_URL;

  afterEach(() => {
    process.env.RABBITMQ_URL = originalUrl;
  });

  it('fails fast when RABBITMQ_URL is not configured', async () => {
    delete process.env.RABBITMQ_URL;

    await expect(new DlqRedrive().list()).rejects.toThrow(
      'RABBITMQ_URL is required',
    );
    await expect(new DlqRedrive().redrive()).rejects.toThrow(
      'RABBITMQ_URL is required',
    );
  });
});
