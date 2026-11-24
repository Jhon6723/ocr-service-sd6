export interface RabbitMqConnectRetryConfig {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs: number;
}

export interface RabbitMqConfig {
  url: string;
  publishTimeoutMs: number;
  connectRetry: RabbitMqConnectRetryConfig;
}

export const RABBITMQ_PUBLISH_TIMEOUT_DEFAULT_MS = 5000;
export const RABBITMQ_CONNECT_MAX_ATTEMPTS_DEFAULT = 10;
export const RABBITMQ_CONNECT_INITIAL_DELAY_DEFAULT_MS = 500;
export const RABBITMQ_CONNECT_MAX_DELAY_DEFAULT_MS = 5000;

export function validateRabbitMqConfig(
  env: NodeJS.ProcessEnv = process.env,
): RabbitMqConfig {
  return {
    url: validateRabbitMqUrl(env),
    publishTimeoutMs: readPositiveInteger(
      'RABBITMQ_PUBLISH_TIMEOUT_MS',
      env.RABBITMQ_PUBLISH_TIMEOUT_MS,
      RABBITMQ_PUBLISH_TIMEOUT_DEFAULT_MS,
    ),
    connectRetry: validateRabbitMqConnectRetryConfig(env),
  };
}

export function validateRabbitMqConnectRetryConfig(
  env: NodeJS.ProcessEnv = process.env,
): RabbitMqConnectRetryConfig {
  const maxAttempts = readPositiveInteger(
    'RABBITMQ_CONNECT_MAX_ATTEMPTS',
    env.RABBITMQ_CONNECT_MAX_ATTEMPTS,
    RABBITMQ_CONNECT_MAX_ATTEMPTS_DEFAULT,
  );
  const initialDelayMs = readPositiveInteger(
    'RABBITMQ_CONNECT_INITIAL_DELAY_MS',
    env.RABBITMQ_CONNECT_INITIAL_DELAY_MS,
    RABBITMQ_CONNECT_INITIAL_DELAY_DEFAULT_MS,
  );
  const maxDelayMs = readPositiveInteger(
    'RABBITMQ_CONNECT_MAX_DELAY_MS',
    env.RABBITMQ_CONNECT_MAX_DELAY_MS,
    Math.max(RABBITMQ_CONNECT_MAX_DELAY_DEFAULT_MS, initialDelayMs),
  );

  if (maxDelayMs < initialDelayMs) {
    throw new Error(
      'RABBITMQ_CONNECT_MAX_DELAY_MS must be greater than or equal to RABBITMQ_CONNECT_INITIAL_DELAY_MS',
    );
  }

  return {
    maxAttempts,
    initialDelayMs,
    maxDelayMs,
  };
}

export function validateRabbitMqUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = env.RABBITMQ_URL?.trim();

  if (!value) {
    throw new Error('RABBITMQ_URL is required');
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error('RABBITMQ_URL must be a valid amqp:// or amqps:// URL');
  }

  if (
    (url.protocol !== 'amqp:' && url.protocol !== 'amqps:') ||
    url.hostname.length === 0
  ) {
    throw new Error('RABBITMQ_URL must be a valid amqp:// or amqps:// URL');
  }

  return value;
}

function readPositiveInteger(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be a positive integer`);
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}
