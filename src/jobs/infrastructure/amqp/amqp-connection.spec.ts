import type * as amqp from 'amqplib';
import { connectAmqpWithRetry } from './amqp-connection';

describe('connectAmqpWithRetry', () => {
  it('returns the connection immediately when the first attempt succeeds', async () => {
    const fakeConnection = { close: jest.fn() } as unknown as amqp.ChannelModel;
    const connectFn = jest.fn().mockResolvedValue(fakeConnection);
    const sleepFn = jest.fn().mockResolvedValue(undefined);
    const onRetry = jest.fn();

    const result = await connectAmqpWithRetry('amqp://localhost:5672', {
      connectFn,
      sleepFn,
      onRetry,
    });

    expect(result).toBe(fakeConnection);
    expect(connectFn).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('retries with capped exponential backoff until RabbitMQ accepts the connection', async () => {
    const fakeConnection = { close: jest.fn() } as unknown as amqp.ChannelModel;
    const firstError = new Error('connect ECONNREFUSED 192.168.64.5:5672');
    const secondError = new Error('Socket closed abruptly during opening handshake');
    const thirdError = new Error('Broker still booting');
    const connectFn = jest
      .fn()
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError)
      .mockRejectedValueOnce(thirdError)
      .mockResolvedValueOnce(fakeConnection);
    const delays: number[] = [];
    const retries: Array<{ attempt: number; maxAttempts: number; delayMs: number }> = [];

    const result = await connectAmqpWithRetry('amqp://localhost:5672', {
      maxAttempts: 5,
      initialDelayMs: 500,
      maxDelayMs: 1500,
      connectFn,
      sleepFn: async (delayMs) => {
        delays.push(delayMs);
      },
      onRetry: (attempt, maxAttempts, delayMs) => {
        retries.push({ attempt, maxAttempts, delayMs });
      },
    });

    expect(result).toBe(fakeConnection);
    expect(connectFn).toHaveBeenCalledTimes(4);
    expect(delays).toEqual([500, 1000, 1500]);
    expect(retries).toEqual([
      { attempt: 1, maxAttempts: 5, delayMs: 500 },
      { attempt: 2, maxAttempts: 5, delayMs: 1000 },
      { attempt: 3, maxAttempts: 5, delayMs: 1500 },
    ]);
  });

  it('rethrows the last error once maxAttempts is exhausted', async () => {
    const connectFn = jest
      .fn()
      .mockRejectedValueOnce(new Error('attempt 1 failed'))
      .mockRejectedValueOnce(new Error('attempt 2 failed'));
    const sleepFn = jest.fn().mockResolvedValue(undefined);

    await expect(
      connectAmqpWithRetry('amqp://localhost:5672', {
        maxAttempts: 2,
        initialDelayMs: 250,
        maxDelayMs: 1000,
        connectFn,
        sleepFn,
      }),
    ).rejects.toThrow('attempt 2 failed');

    expect(connectFn).toHaveBeenCalledTimes(2);
    expect(sleepFn).toHaveBeenCalledTimes(1);
    expect(sleepFn).toHaveBeenCalledWith(250);
  });
});
