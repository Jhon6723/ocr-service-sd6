import {
  OUTBOX_RELAY_DEFAULTS,
  validateOutboxRelayConfig,
} from './outbox-relay.config';

describe('validateOutboxRelayConfig', () => {
  it('uses the documented defaults when variables are absent', () => {
    expect(validateOutboxRelayConfig({})).toEqual(OUTBOX_RELAY_DEFAULTS);
  });

  it('reads positive integer overrides', () => {
    expect(
      validateOutboxRelayConfig({
        OUTBOX_RELAY_POLL_INTERVAL_MS: '250',
        OUTBOX_RELAY_BATCH_SIZE: '3',
        OUTBOX_RELAY_MAX_ATTEMPTS: '7',
      }),
    ).toEqual({
      pollIntervalMs: 250,
      batchSize: 3,
      maxAttempts: 7,
    });
  });

  it.each([
    ['OUTBOX_RELAY_POLL_INTERVAL_MS', '0'],
    ['OUTBOX_RELAY_POLL_INTERVAL_MS', '-1'],
    ['OUTBOX_RELAY_POLL_INTERVAL_MS', '1.5'],
    ['OUTBOX_RELAY_BATCH_SIZE', 'abc'],
    ['OUTBOX_RELAY_BATCH_SIZE', ''],
    ['OUTBOX_RELAY_MAX_ATTEMPTS', '1e3'],
  ])('rejects %s=%s with a clear message', (name, value) => {
    expect(() => validateOutboxRelayConfig({ [name]: value })).toThrow(
      `${name} must be a positive integer`,
    );
  });
});
