import { validatePort } from './env.validation';

describe('validatePort', () => {
  it('uses the default port when PORT is undefined', () => {
    expect(validatePort(undefined)).toBe(3000);
  });

  it.each(['1', '3000', '65535'])('accepts the valid port %s', (value) => {
    expect(validatePort(value)).toBe(Number(value));
  });

  it.each(['', '0', '65536', '-1', '3.5', 'abc', ' 3000 '])(
    'rejects the invalid port %p',
    (value) => {
      expect(() => validatePort(value)).toThrow(
        'PORT must be an integer between 1 and 65535',
      );
    },
  );
});
