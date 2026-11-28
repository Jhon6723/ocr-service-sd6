import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import {
  validateRabbitMqConnectRetryConfig,
  validateRabbitMqUrl,
} from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { startWorkerMetricsServer } from '../shared/observability/worker-metrics';
import { AmqpConsumer } from './amqp-consumer';
import { WorkerModule } from './worker.module';
import '../shared/observability/ocr-worker-tracing';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('ocr-worker');
  validateRabbitMqUrl();
  validateRabbitMqConnectRetryConfig();

  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger,
  });

  const metricsServer = await startWorkerMetricsServer().catch(
    async (error: unknown) => {
      await app.close();
      throw error;
    },
  );

  const closeMetrics = (): void => {
    metricsServer.close();
  };

  process.once('SIGINT', closeMetrics);
  process.once('SIGTERM', closeMetrics);
  app.enableShutdownHooks();

  const consumer = app.get(AmqpConsumer);
  consumer.onUnexpectedDisconnect(() => {
    logger.error(
      'Terminating OCR Background Worker after unexpected AMQP disconnect so the orchestrator can restart it cleanly',
      undefined,
      'Bootstrap',
    );

    process.exitCode = 1;
    closeMetrics();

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
