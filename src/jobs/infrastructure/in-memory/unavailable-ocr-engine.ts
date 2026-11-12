import { OcrEngineFailure } from '../../domain/errors/ocr-engine-failure.error';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import type {
  OcrEngine,
  OcrEngineResult,
} from '../../domain/ports/ocr-engine.port';

export class UnavailableOcrEngine implements OcrEngine {
  async recognize(): Promise<OcrEngineResult> {
    throw new OcrEngineFailure(
      OcrErrorCode.EngineUnavailable,
      'OCR engine is not available in this scaffold',
      true,
    );
  }
}
