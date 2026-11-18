import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { validatePort } from './shared/config/env.validation';
import { JsonLogger } from './shared/logging/json.logger';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('ocr-api');
  const port = validatePort(process.env.PORT);
  const app = await NestFactory.create(AppModule, { logger });

  await app.listen(port);
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('ocr-api').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
