import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // Habilita los hooks de apagado ordenado nativos de NestJS (SIGTERM, SIGINT)
  app.enableShutdownHooks();
  console.log('OCR Background Worker is up and listening for jobs...');
}

void bootstrap();
