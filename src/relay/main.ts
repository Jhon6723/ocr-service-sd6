import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { OutboxRelay } from '../jobs/application/services/outbox-relay';
import { validateOutboxRelayConfig } from '../shared/config/outbox-relay.config';
import { validateRabbitMqConfig } from '../shared/config/rabbitmq.config';
import { JsonLogger } from '../shared/logging/json.logger';
import { RelayModule } from './relay.module';
import { startRelayMetricsServer } from '../shared/observability/relay-metrics';

async function bootstrap(): Promise<void> {
  const logger = new JsonLogger('ocr-relay');

  if (!process.env.DATABASE_URL?.trim()) {
    logger.error('DATABASE_URL is required to run the outbox relay', undefined, 'Bootstrap');
    process.exitCode = 1;
    return;
  }

  validateOutboxRelayConfig();
  validateRabbitMqConfig();

  const app = await NestFactory.createApplicationContext(RelayModule, {
    logger,
  });
  const relay = app.get(OutboxRelay);
  let shuttingDown = false;

  const metricsServer = await startRelayMetricsServer().catch(async (error: unknown) => {
    await app.close();
    throw error;
  });

  relay.start();

  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }

    shuttingDown = true;

    try {
      await relay.stop();
    } finally {
      metricsServer.close();
      await app.close();
    }
  };

  const handleSignal = (): void => {
    void shutdown().catch((error: unknown) => {
      logger.error(error, undefined, 'OutboxRelay');
      process.exitCode = 1;
    });
  };

  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);
}

bootstrap().catch((error: unknown) => {
  new JsonLogger('ocr-relay').error(error, undefined, 'Bootstrap');
  process.exitCode = 1;
});
