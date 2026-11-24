import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import {
  validateRabbitMqConnectRetryConfig,
  validateRabbitMqUrl,
} from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { AmqpConsumer } from './amqp-consumer';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('ocr-worker');
  validateRabbitMqUrl();
  validateRabbitMqConnectRetryConfig();
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger,
  });
  // Habilita los hooks de apagado ordenado nativos de NestJS (SIGTERM, SIGINT)
  app.enableShutdownHooks();

  const consumer = app.get(AmqpConsumer);
  consumer.onUnexpectedDisconnect(() => {
    logger.error(
      'Terminating OCR Background Worker after unexpected AMQP disconnect so the orchestrator can restart it cleanly',
      undefined,
      'Bootstrap',
    );
    process.exitCode = 1;
    void app.close().finally(() => {
      process.exit(1);
    });
  });

  logger.log('OCR Background Worker is up and listening for jobs...', 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('ocr-worker').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
