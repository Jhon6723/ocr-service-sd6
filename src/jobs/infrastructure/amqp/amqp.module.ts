import { Module } from '@nestjs/common';
import * as amqp from 'amqplib';
import { AmqpTopologyInitializer } from './amqp-topology.initializer';

/**
 * Worker-side AMQP infrastructure: the consuming channel plus the topology
 * initializer. Publishing is selected per process through JOB_PUBLISHER in
 * JobsModule (see its env-driven factory), so this module stays un-imported
 * by the API.
 */
@Module({
    providers: [
        {
            provide: 'AMQP_CONNECTION',
            useFactory: async (): Promise<amqp.ChannelModel> => {
                const url = process.env.RABBITMQ_URL || 'amqp://ocr:ocr_dev_pass@localhost:5672';
                return amqp.connect(url);
            },
        },
        {
            provide: 'AMQP_CHANNEL',
            useFactory: async (connection: amqp.ChannelModel): Promise<amqp.Channel> => {
                return connection.createChannel();
            },
            inject: ['AMQP_CONNECTION'],
        },
        AmqpTopologyInitializer,
    ],
    exports: ['AMQP_CHANNEL', AmqpTopologyInitializer],
})
export class AmqpInfrastructureModule {}
