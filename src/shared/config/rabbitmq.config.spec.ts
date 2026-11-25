import {
  RABBITMQ_CONNECT_INITIAL_DELAY_DEFAULT_MS,
  RABBITMQ_CONNECT_MAX_ATTEMPTS_DEFAULT,
  RABBITMQ_CONNECT_MAX_DELAY_DEFAULT_MS,
  RABBITMQ_PUBLISH_TIMEOUT_DEFAULT_MS,
  validateRabbitMqConfig,
  validateRabbitMqConnectRetryConfig,
  validateRabbitMqUrl,
} from './rabbitmq.config';

describe('validateRabbitMqConfig', () => {
  it('uses the default publish timeout and retry settings when variables are absent', () => {
    expect(
      validateRabbitMqConfig({
        RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
      }),
    ).toEqual({
      url: 'amqp://guest:guest@localhost:5672',
      publishTimeoutMs: RABBITMQ_PUBLISH_TIMEOUT_DEFAULT_MS,
      connectRetry: {
        maxAttempts: RABBITMQ_CONNECT_MAX_ATTEMPTS_DEFAULT,
        initialDelayMs: RABBITMQ_CONNECT_INITIAL_DELAY_DEFAULT_MS,
        maxDelayMs: RABBITMQ_CONNECT_MAX_DELAY_DEFAULT_MS,
      },
    });
  });

  it('accepts amqps URLs and positive integer overrides', () => {
    expect(
      validateRabbitMqConfig({
        RABBITMQ_URL: 'amqps://rabbitmq.example.test:5671',
        RABBITMQ_PUBLISH_TIMEOUT_MS: '2500',
        RABBITMQ_CONNECT_MAX_ATTEMPTS: '6',
        RABBITMQ_CONNECT_INITIAL_DELAY_MS: '300',
        RABBITMQ_CONNECT_MAX_DELAY_MS: '3000',
      }),
    ).toEqual({
      url: 'amqps://rabbitmq.example.test:5671',
      publishTimeoutMs: 2500,
      connectRetry: {
        maxAttempts: 6,
        initialDelayMs: 300,
        maxDelayMs: 3000,
      },
    });
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('rejects a %s RABBITMQ_URL', (_label, value) => {
    expect(() =>
      validateRabbitMqConfig(
        value === undefined ? {} : { RABBITMQ_URL: value },
      ),
    ).toThrow('RABBITMQ_URL is required');
  });

  it.each([
    'http://localhost:15672',
    'amqp://',
    'not-a-url',
  ])('rejects invalid RABBITMQ_URL=%s', (value) => {
    expect(() => validateRabbitMqUrl({ RABBITMQ_URL: value })).toThrow(
      'RABBITMQ_URL must be a valid amqp:// or amqps:// URL',
    );
  });

  it.each(['0', '-1', '1.5', 'abc', ''])(
    'rejects RABBITMQ_PUBLISH_TIMEOUT_MS=%s',
    (value) => {
      expect(() =>
        validateRabbitMqConfig({
          RABBITMQ_URL: 'amqp://localhost:5672',
          RABBITMQ_PUBLISH_TIMEOUT_MS: value,
        }),
      ).toThrow('RABBITMQ_PUBLISH_TIMEOUT_MS must be a positive integer');
    },
  );

  it.each([
    'RABBITMQ_CONNECT_MAX_ATTEMPTS',
    'RABBITMQ_CONNECT_INITIAL_DELAY_MS',
    'RABBITMQ_CONNECT_MAX_DELAY_MS',
  ])('rejects non-positive %s', (variableName) => {
    expect(() =>
      validateRabbitMqConnectRetryConfig({
        [variableName]: '0',
      }),
    ).toThrow(`${variableName} must be a positive integer`);
  });

  it('rejects RABBITMQ_CONNECT_MAX_DELAY_MS smaller than RABBITMQ_CONNECT_INITIAL_DELAY_MS', () => {
    expect(() =>
      validateRabbitMqConnectRetryConfig({
        RABBITMQ_CONNECT_INITIAL_DELAY_MS: '2000',
        RABBITMQ_CONNECT_MAX_DELAY_MS: '1000',
      }),
    ).toThrow(
      'RABBITMQ_CONNECT_MAX_DELAY_MS must be greater than or equal to RABBITMQ_CONNECT_INITIAL_DELAY_MS',
    );
  });
});
