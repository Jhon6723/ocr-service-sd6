import { Module } from '@nestjs/common';
import * as amqp from 'amqplib';
import { validateRabbitMqUrl } from '../../../shared/config/rabbitmq.config';
import { AmqpTopologyInitializer } from './amqp-topology.initializer';

@Module({
  providers: [
    {
      provide: 'AMQP_CONNECTION',
      useFactory: async (): Promise<amqp.ChannelModel> => {
        const url = validateRabbitMqUrl();
        return amqp.connect(url);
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
