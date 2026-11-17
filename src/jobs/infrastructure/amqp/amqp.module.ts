import { Module, Global } from '@nestjs/common';
import * as amqp from 'amqplib';
import { JOB_PUBLISHER } from '../../jobs/domain/ports/job-publisher.port';
import { AmqpJobPublisher } from './amqp-job.publisher';
import { AmqpTopologyInitializer } from './amqp-topology.initializer';
import { AmqpConsumer } from '../../worker/amqp-consumer';
import { ProcessJobUseCase } from '../../jobs/application/use-cases/process-job.use-case';
import { JobsModule } from '../../jobs/jobs.module';

@Global()
@Module({
    imports: [JobsModule],
    providers: [
        {
            provide: 'AMQP_CONNECTION',
            useFactory: async () => {
                const url = process.env.RABBITMQ_URL || 'amqp://localhost:5672';
                return amqp.connect(url);
            },
        },
        {
            provide: 'AMQP_CONFIRM_CHANNEL',
            useFactory: async (connection: amqp.Connection) => {
                const channel = await connection.createConfirmChannel();
                return channel;
            },
            inject: ['AMQP_CONNECTION'],
        },
        {
            provide: 'AMQP_CHANNEL',
            useFactory: async (connection: amqp.Connection) => {
                const channel = await connection.createChannel();
                return channel;
            },
            inject: ['AMQP_CONNECTION'],
        },
        AmqpTopologyInitializer,
        {
            provide: JOB_PUBLISHER,
            useClass: AmqpJobPublisher,
        },
        {
            provide: AmqpConsumer,
            useFactory: async (channel: amqp.Channel, processJobUseCase: ProcessJobUseCase, topology: AmqpTopologyInitializer) => {
                await topology.setupTopology();
                const consumer = new AmqpConsumer(channel, processJobUseCase);
                await consumer.startConsuming();
                return consumer;
            },
            inject: ['AMQP_CHANNEL', ProcessJobUseCase, AmqpTopologyInitializer],
        },
    ],
    exports: [JOB_PUBLISHER, 'AMQP_CONFIRM_CHANNEL', 'AMQP_CHANNEL'],
})
export class AmqpInfrastructureModule {}
