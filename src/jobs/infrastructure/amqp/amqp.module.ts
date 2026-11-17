import { Module, Global } from '@nestjs/common';
import * as amqp from 'amqplib';
import { JOB_PUBLISHER } from '../../domain/ports/job-publisher.port';
import { AmqpJobPublisher } from './amqp-job.publisher';
import { AmqpTopologyInitializer } from './amqp-topology.initializer';
import { JobsModule } from '../../jobs.module';

@Global()
@Module({
    imports: [JobsModule],
    providers: [
        {
            provide: 'AMQP_CONNECTION',
        useFactory: async (): Promise<amqp.ChannelModel> => {
            const url = process.env.RABBITMQ_URL || 'amqp://ocr:ocr_dev_pass@localhost:5672';
            return amqp.connect(url);
        },
        },
        {
            provide: 'AMQP_CONFIRM_CHANNEL',
        useFactory: async (connection: amqp.ChannelModel): Promise<amqp.ConfirmChannel> => {
            return connection.createConfirmChannel();
        },
        inject: ['AMQP_CONNECTION'],
        },
        {
            provide: 'AMQP_CHANNEL',
        useFactory: async (connection: amqp.ChannelModel): Promise<amqp.Channel> => {
            return connection.createChannel();
        },
        inject: ['AMQP_CONNECTION'],
        },
        AmqpTopologyInitializer,
        {
            provide: JOB_PUBLISHER,
        useClass: AmqpJobPublisher,
        },
    ],
    exports: [JOB_PUBLISHER, 'AMQP_CONFIRM_CHANNEL', 'AMQP_CHANNEL', AmqpTopologyInitializer],
})
export class AmqpInfrastructureModule {}
