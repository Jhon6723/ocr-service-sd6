import { Module } from '@nestjs/common';
import { ScopeGuard } from '../auth/scope.guard';
import { configProvider } from '../config.provider';
import { OcrController } from './ocr.controller';
import { OcrStore } from './ocr.store';

@Module({
  controllers: [OcrController],
  providers: [configProvider, OcrStore, ScopeGuard],
})
export class OcrModule {}
