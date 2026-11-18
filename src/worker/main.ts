import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { validateRabbitMqUrl } from '../shared/config/rabbitmq.config';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  validateRabbitMqUrl();
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // Habilita los hooks de apagado ordenado nativos de NestJS (SIGTERM, SIGINT)
  app.enableShutdownHooks();
  console.log('OCR Background Worker is up and listening for jobs...');
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
