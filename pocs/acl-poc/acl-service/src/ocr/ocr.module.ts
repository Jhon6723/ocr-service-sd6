import { Module } from '@nestjs/common';
import { ScopeGuard } from '../auth/scope.guard';
import { PocConfig } from '../config';
import { configProvider, POC_CONFIG } from '../config.provider';
import { OcrController } from './ocr.controller';
import { MockOcrEngine, OCR_ENGINE, ScribeOcrEngine } from './ocr.engine';
import { OcrStore } from './ocr.store';

@Module({
  controllers: [OcrController],
  providers: [
    configProvider,
    MockOcrEngine,
    ScribeOcrEngine,
    {
      provide: OCR_ENGINE,
      inject: [POC_CONFIG, ScribeOcrEngine, MockOcrEngine],
      useFactory: (
        config: PocConfig,
        scribe: ScribeOcrEngine,
        mock: MockOcrEngine,
      ) => (config.ocrEngine === 'mock' ? mock : scribe),
    },
    OcrStore,
    ScopeGuard,
  ],
})
export class OcrModule {}
