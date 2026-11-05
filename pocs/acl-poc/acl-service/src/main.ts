import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { json } from 'express';
import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule);
  // Documents travel base64-encoded inside JSON for this PoC.
  app.use(json({ limit: '25mb' }));
  await app.listen(config.port, '0.0.0.0');
  console.log(`ACL PoC listening on :${config.port}`);
  console.log(`  legacy surface: POST /acl/v1/parse (Bearer $ACL_BEARER_TOKEN)`);
  console.log(`  ocr surface:    /v1/ocr/jobs*   (Bearer $OCR_BEARER_TOKEN)`);
  console.log(`  ocr api url:    ${config.ocrApiUrl}`);
  console.log(`  ocr engine:     ${config.ocrEngine}`);
}

bootstrap();
