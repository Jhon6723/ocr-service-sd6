import type { OcrErrorCode } from '../enums/ocr-error-code.enum';

export class OcrEngineFailure extends Error {
  constructor(
    readonly code: OcrErrorCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'OcrEngineFailure';
  }
}
