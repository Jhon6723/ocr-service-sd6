import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import * as amqp from 'amqplib';
import { ProcessJobUseCase } from '../jobs/application/use-cases/process-job.use-case';
import { AmqpTopologyInitializer } from '../jobs/infrastructure/amqp/amqp-topology.initializer';

@Injectable()
export class AmqpConsumer implements OnModuleInit, OnApplicationShutdown {
    private readonly logger = new Logger(AmqpConsumer.name);
    private isShuttingDown = false;
    private activeConsumerTag: string | null = null;

    constructor(
        @Inject('AMQP_CHANNEL') private readonly channel: amqp.Channel,
                private readonly processJobUseCase: ProcessJobUseCase,
                private readonly topologyInitializer: AmqpTopologyInitializer,
    ) {}

    async onModuleInit(): Promise<void> {
        await this.topologyInitializer.setupTopology();
        await this.startConsuming();
    }

    async startConsuming(): Promise<void> {
        await this.channel.prefetch(1);

        const { consumerTag } = await this.channel.consume(
            'ocr.jobs.queue',
            async (msg) => {
                if (!msg || this.isShuttingDown) {
                    return;
                }

                try {
                    const content = JSON.parse(msg.content.toString());
                    const attempt = (msg.properties.headers?.['x-retry-attempt'] as number) ?? 1;

                    this.logger.log(`Processing job ${content.job_id} (attempt ${attempt})`);

                    const result = await this.processJobUseCase.execute({
                        jobId: content.job_id,
                        attempt,
                    });

                    if (result.outcome === 'succeeded' || result.outcome === 'already_succeeded') {
                        this.channel.ack(msg);
                        this.logger.log(`Job ${content.job_id} completed successfully and acknowledged.`);
                    } else if (result.outcome === 'retry') {
                        this.channel.ack(msg);
                        this.logger.warn(`Job ${content.job_id} failed transiently, requeued via retry exchange.`);
                    } else {
                        this.channel.nack(msg, false, false);
                        this.logger.error(`Job ${content.job_id} routed to DLQ due to outcome: ${result.outcome}`);
                    }
                } catch (error) {
                    this.logger.error(`Unexpected error consuming message: ${(error as Error).message}`);
                    this.channel.nack(msg, false, false);
                }
            },
            { noAck: false },
        );

        this.activeConsumerTag = consumerTag;
        this.logger.log('AmqpConsumer listening on ocr.jobs.queue with prefetch 1');
    }

    async onApplicationShutdown(): Promise<void> {
        this.logger.log('Graceful shutdown: stopping AMQP consumer...');
        this.isShuttingDown = true;

        if (this.activeConsumerTag) {
            await this.channel.cancel(this.activeConsumerTag);
            this.logger.log('AMQP consumer cancelled safely.');
        }
    }
}
