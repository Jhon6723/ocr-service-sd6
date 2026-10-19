import { Module } from '@nestjs/common';
import { AclModule } from './acl/acl.module';
import { OcrModule } from './ocr/ocr.module';

/**
 * One process hosts both surfaces for convenience:
 *   /acl/v1/*   - legacy-facing contract (what the monolith's plugin calls)
 *   /v1/ocr/*   - new-model contract (what a real OCR service would expose)
 * The ACL still reaches the OCR API over HTTP, so the wire boundary is real.
 */
@Module({
  imports: [AclModule, OcrModule],
})
export class AppModule {}
