export interface RabbitMqConfig {
  url: string;
  publishTimeoutMs: number;
}

export const RABBITMQ_PUBLISH_TIMEOUT_DEFAULT_MS = 5000;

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
