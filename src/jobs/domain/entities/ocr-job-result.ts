export interface OcrJobResult {
  readonly resultRef: string;
  readonly text: string;
  readonly pageCount: number;
  readonly warnings: readonly string[];
}

export function createOcrJobResult(input: OcrJobResult): OcrJobResult {
  const resultRef = input.resultRef.trim();

  if (resultRef.length === 0) {
    throw new Error('OcrJobResult resultRef must not be empty');
  }

  if (typeof input.text !== 'string') {
    throw new Error('OcrJobResult text must be a string');
  }

  if (!Number.isInteger(input.pageCount) || input.pageCount < 0) {
    throw new Error('OcrJobResult pageCount must be a non-negative integer');
  }

  if (
    !Array.isArray(input.warnings) ||
    input.warnings.some((warning) => typeof warning !== 'string')
  ) {
    throw new Error('OcrJobResult warnings must be an array of strings');
  }

  return Object.freeze({
    resultRef,
    text: input.text,
    pageCount: input.pageCount,
    warnings: Object.freeze([...input.warnings]),
  });
}
