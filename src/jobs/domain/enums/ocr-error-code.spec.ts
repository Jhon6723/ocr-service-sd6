import { OcrErrorCode } from './ocr-error-code.enum';

describe('OcrErrorCode', () => {
  it('defines the stable error codes documented for the OCR service', () => {
    expect(Object.values(OcrErrorCode)).toEqual([
      'UNSUPPORTED_MEDIA_TYPE',
      'FILE_TOO_LARGE',
      'ENCRYPTED_PDF',
      'OCR_TIMEOUT',
      'ENGINE_UNAVAILABLE',
      'INTERNAL',
      'INVALID_REQUEST',
    ]);
  });
});
