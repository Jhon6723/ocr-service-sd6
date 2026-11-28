import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { validatePort } from './shared/config/env.validation';
import { JsonLogger } from './shared/logging/json.logger';
import { registerHttpMetrics } from './shared/observability/http-metrics';
import './shared/observability/ocr-api-tracing';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('ocr-api');
  const port = validatePort(process.env.PORT);
  const app = await NestFactory.create(AppModule, { logger });
  registerHttpMetrics(app.getHttpAdapter().getInstance());

  await app.listen(port);
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('ocr-api').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
