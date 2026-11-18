import {
  RABBITMQ_PUBLISH_TIMEOUT_DEFAULT_MS,
  validateRabbitMqConfig,
  validateRabbitMqUrl,
} from './rabbitmq.config';

describe('validateRabbitMqConfig', () => {
  it('uses the default publish timeout when the variable is absent', () => {
    expect(
      validateRabbitMqConfig({
        RABBITMQ_URL: 'amqp://guest:guest@localhost:5672',
      }),
    ).toEqual({
      url: 'amqp://guest:guest@localhost:5672',
      publishTimeoutMs: RABBITMQ_PUBLISH_TIMEOUT_DEFAULT_MS,
    });
  });

  it('accepts amqps URLs and positive integer overrides', () => {
    expect(
      validateRabbitMqConfig({
        RABBITMQ_URL: 'amqps://rabbitmq.example.test:5671',
        RABBITMQ_PUBLISH_TIMEOUT_MS: '2500',
      }),
    ).toEqual({
      url: 'amqps://rabbitmq.example.test:5671',
      publishTimeoutMs: 2500,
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
});
