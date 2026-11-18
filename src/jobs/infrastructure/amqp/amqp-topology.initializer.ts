import { Injectable, Logger, Inject } from '@nestjs/common';
import * as amqp from 'amqplib';

@Injectable()
export class AmqpTopologyInitializer {
    private readonly logger = new Logger(AmqpTopologyInitializer.name);

    constructor(@Inject('AMQP_CHANNEL') private readonly channel: amqp.Channel) {}

    async setupTopology(): Promise<void> {
        this.logger.log('Setting up RabbitMQ exchanges, quorum queues and DLX topology...');
        await this.channel.assertExchange('ocr.dlx', 'topic', { durable: true });
        await this.channel.assertQueue('ocr.jobs.dlq', {
            durable: true,
            arguments: { 'x-queue-type': 'quorum' },
        });
        await this.channel.bindQueue('ocr.jobs.dlq', 'ocr.dlx', 'ocr.job.dead');
        await this.channel.assertExchange('ocr.commands', 'topic', { durable: true });
        await this.channel.assertQueue('ocr.jobs.queue', {
            durable: true,
            arguments: {
                'x-queue-type': 'quorum',
                'x-dead-letter-exchange': 'ocr.dlx',
                'x-dead-letter-routing-key': 'ocr.job.dead',
            },
        });
        await this.channel.bindQueue('ocr.jobs.queue', 'ocr.commands', 'ocr.job.queue');
        await this.channel.assertExchange('ocr.retry', 'topic', { durable: true });
        await this.channel.assertQueue('ocr.jobs.retry', {
            durable: true,
            arguments: {
                'x-queue-type': 'quorum',
                'x-dead-letter-exchange': 'ocr.commands',
                'x-dead-letter-routing-key': 'ocr.job.queue',
                'x-message-ttl': 5000,
            },
        });
        await this.channel.bindQueue('ocr.jobs.retry', 'ocr.retry', 'ocr.job.retry');
        await this.channel.assertExchange('ocr.events', 'topic', { durable: true });
        this.logger.log('RabbitMQ topology successfully initialized.');
    }
}
