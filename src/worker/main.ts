import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { validateRabbitMqUrl } from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('ocr-worker');
  validateRabbitMqUrl();
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger,
  });
  // Habilita los hooks de apagado ordenado nativos de NestJS (SIGTERM, SIGINT)
  app.enableShutdownHooks();
  logger.log('OCR Background Worker is up and listening for jobs...', 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('ocr-worker').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
