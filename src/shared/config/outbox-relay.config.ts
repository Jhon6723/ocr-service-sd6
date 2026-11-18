export interface OutboxRelayConfig {
  pollIntervalMs: number;
  batchSize: number;
  maxAttempts: number;
}

export const OUTBOX_RELAY_DEFAULTS: OutboxRelayConfig = {
  pollIntervalMs: 1000,
  batchSize: 10,
  maxAttempts: 5,
};

const ENV_NAMES = {
  pollIntervalMs: 'OUTBOX_RELAY_POLL_INTERVAL_MS',
  batchSize: 'OUTBOX_RELAY_BATCH_SIZE',
  maxAttempts: 'OUTBOX_RELAY_MAX_ATTEMPTS',
} as const;

export function validateOutboxRelayConfig(
  env: NodeJS.ProcessEnv = process.env,
): OutboxRelayConfig {
  return {
    pollIntervalMs: readPositiveInteger(
      ENV_NAMES.pollIntervalMs,
      env[ENV_NAMES.pollIntervalMs],
      OUTBOX_RELAY_DEFAULTS.pollIntervalMs,
    ),
    batchSize: readPositiveInteger(
      ENV_NAMES.batchSize,
      env[ENV_NAMES.batchSize],
      OUTBOX_RELAY_DEFAULTS.batchSize,
    ),
    maxAttempts: readPositiveInteger(
      ENV_NAMES.maxAttempts,
      env[ENV_NAMES.maxAttempts],
      OUTBOX_RELAY_DEFAULTS.maxAttempts,
    ),
  };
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
