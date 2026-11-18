import {
  normalizeCorrelationId,
  readCorrelationIdHeader,
  resolveCorrelationId,
} from './correlation-id';

describe('correlation id helpers', () => {
  it.each([
    ['  correlation-1  ', 'correlation-1'],
    ['', undefined],
    ['   ', undefined],
    [undefined, undefined],
    [42, undefined],
  ])('normalizes %p', (value, expected) => {
    expect(normalizeCorrelationId(value)).toBe(expected);
  });

  it('prefers x-correlation-id over x-request-id', () => {
    expect(
      readCorrelationIdHeader({
        'x-correlation-id': 'correlation-1',
        'x-request-id': 'request-1',
      }),
    ).toBe('correlation-1');
  });

  it('falls back to x-request-id', () => {
    expect(
      readCorrelationIdHeader({ 'x-request-id': 'request-1' }),
    ).toBe('request-1');
  });

  it('reads the first value when the header is repeated', () => {
    expect(
      readCorrelationIdHeader({
        'x-correlation-id': ['correlation-1', 'correlation-2'],
      }),
    ).toBe('correlation-1');
  });

  it('ignores empty headers and generates a correlation id', () => {
    expect(readCorrelationIdHeader({ 'x-correlation-id': '  ' })).toBeUndefined();
    expect(resolveCorrelationId(undefined)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('resolves candidates in order', () => {
    expect(resolveCorrelationId(undefined, ' correlation-1 ', 'correlation-2')).toBe(
      'correlation-1',
    );
  });
});
