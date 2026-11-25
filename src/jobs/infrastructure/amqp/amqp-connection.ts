import * as amqp from 'amqplib';
import type { RabbitMqConnectRetryConfig } from '../../../shared/config/rabbitmq.config';
import {
  RABBITMQ_CONNECT_INITIAL_DELAY_DEFAULT_MS,
  RABBITMQ_CONNECT_MAX_ATTEMPTS_DEFAULT,
  RABBITMQ_CONNECT_MAX_DELAY_DEFAULT_MS,
} from '../../../shared/config/rabbitmq.config';

export interface ConnectAmqpOptions extends Partial<RabbitMqConnectRetryConfig> {
  connectFn?: (url: string) => Promise<amqp.ChannelModel>;
  sleepFn?: (delayMs: number) => Promise<void>;
  onRetry?: (
    attempt: number,
    maxAttempts: number,
    delayMs: number,
    error: unknown,
  ) => void;
}

const defaultSleep = (delayMs: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, delayMs));

export async function connectAmqpWithRetry(
  url: string,
  options: ConnectAmqpOptions = {},
): Promise<amqp.ChannelModel> {
  const maxAttempts =
    options.maxAttempts ?? RABBITMQ_CONNECT_MAX_ATTEMPTS_DEFAULT;
  const initialDelayMs =
    options.initialDelayMs ?? RABBITMQ_CONNECT_INITIAL_DELAY_DEFAULT_MS;
  const maxDelayMs =
    options.maxDelayMs ??
    Math.max(RABBITMQ_CONNECT_MAX_DELAY_DEFAULT_MS, initialDelayMs);
  const connectFn = options.connectFn ?? ((target) => amqp.connect(target));
  const sleepFn = options.sleepFn ?? defaultSleep;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await connectFn(url);
    } catch (error) {
      if (attempt >= maxAttempts) {
        throw error;
      }

      const delayMs = Math.min(maxDelayMs, initialDelayMs * 2 ** (attempt - 1));
      options.onRetry?.(attempt, maxAttempts, delayMs, error);
      await sleepFn(delayMs);
    }
  }
}
