import { createOcrJobResult } from './ocr-job-result';

describe('createOcrJobResult', () => {
  it('creates an immutable result with copied warnings', () => {
    const warnings = ['low confidence'];
    const result = createOcrJobResult({
      resultRef: ' result-1 ',
      text: 'recognized text',
      pageCount: 2,
      warnings,
    });

    warnings.push('mutated');

    expect(result).toEqual({
      resultRef: 'result-1',
      text: 'recognized text',
      pageCount: 2,
      warnings: ['low confidence'],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.warnings)).toBe(true);
  });

  it.each(['', '   '])('rejects an empty resultRef %p', (resultRef) => {
    expect(() =>
      createOcrJobResult({
        resultRef,
        text: '',
        pageCount: 0,
        warnings: [],
      }),
    ).toThrow(Error);
  });

  it.each([-1, 1.5, Number.NaN])(
    'rejects invalid pageCount %p',
    (pageCount) => {
      expect(() =>
        createOcrJobResult({
          resultRef: 'result-1',
          text: '',
          pageCount,
          warnings: [],
        }),
      ).toThrow(Error);
    },
  );
});
