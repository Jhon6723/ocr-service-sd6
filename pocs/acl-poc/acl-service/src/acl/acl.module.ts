import { Module } from '@nestjs/common';
import { ScopeGuard } from '../auth/scope.guard';
import { configProvider } from '../config.provider';
import { AclController } from './acl.controller';
import { AclService } from './acl.service';
import { OcrClient } from './ocr-client';

@Module({
  controllers: [AclController],
  providers: [configProvider, AclService, OcrClient, ScopeGuard],
})
export class AclModule {}
