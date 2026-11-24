import { Logger, Module } from '@nestjs/common';
import * as amqp from 'amqplib';
import {
  validateRabbitMqConnectRetryConfig,
  validateRabbitMqUrl,
} from '../../../shared/config/rabbitmq.config';
import { connectAmqpWithRetry } from './amqp-connection';
import { AmqpTopologyInitializer } from './amqp-topology.initializer';

const amqpLogger = new Logger('AmqpInfrastructureModule');

@Module({
  providers: [
    {
      provide: 'AMQP_CONNECTION',
      useFactory: async (): Promise<amqp.ChannelModel> => {
        const url = validateRabbitMqUrl();
        const retryConfig = validateRabbitMqConnectRetryConfig();

        return connectAmqpWithRetry(url, {
          ...retryConfig,
          onRetry: (attempt, maxAttempts, delayMs, error) => {
            const reason =
              error instanceof Error ? error.message : String(error);
            amqpLogger.warn(
              `RabbitMQ connection attempt ${attempt}/${maxAttempts} failed (${reason}); retrying in ${delayMs}ms`,
            );
          },
        });
      },
    },
    {
      provide: 'AMQP_CHANNEL',
      useFactory: async (
        connection: amqp.ChannelModel,
      ): Promise<amqp.Channel> => {
        return connection.createChannel();
      },
      inject: ['AMQP_CONNECTION'],
    },
    AmqpTopologyInitializer,
  ],
  exports: ['AMQP_CHANNEL', 'AMQP_CONNECTION', AmqpTopologyInitializer],
})
export class AmqpInfrastructureModule {}
