import { Inject, Injectable, Logger } from '@nestjs/common';
import * as amqp from 'amqplib';
import type { JobPublisher } from '../../jobs/domain/ports/job-publisher.port';
import type { JobQueuedMessage } from '../../jobs/domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../jobs/domain/messages/ocr-completed.message';

@Injectable()
export class AmqpJobPublisher implements JobPublisher {
    private readonly logger = new Logger(AmqpJobPublisher.name);

    constructor(@Inject('AMQP_CONFIRM_CHANNEL') private readonly channel: amqp.ConfirmChannel) {}

    async publishJobQueued(message: JobQueuedMessage, attempt: number): Promise<void> {
        await this.publishToExchange('ocr.commands', 'ocr.job.queue', message, attempt);
    }

    async publishJobRetry(message: JobQueuedMessage, attempt: number): Promise<void> {
        await this.publishToExchange('ocr.retry', 'ocr.job.retry', message, attempt);
    }

    async publishOcrCompleted(message: OcrCompletedMessage): Promise<void> {
        await this.publishPubSub('ocr.events', 'ocr.job.completed', message);
    }

    private async publishToExchange(
        exchange: string,
        routingKey: string,
        message: JobQueuedMessage,
        attempt: number,
    ): Promise<void> {
        const payload = Buffer.from(JSON.stringify(message));
        const options: amqp.Options.Publish = {
            persistent: true,
            messageId: message.job_id,
            correlationId: message.correlation_id,
            headers: {
                'x-retry-attempt': attempt,
            },
        };

        return new Promise((resolve, reject) => {
            this.channel.publish(exchange, routingKey, payload, options, (err) => {
                if (err) {
                    this.logger.error(`Failed to publish message for job ${message.job_id}: ${err.message}`);
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    }

    private async publishPubSub(
        exchange: string,
        routingKey: string,
        message: OcrCompletedMessage,
    ): Promise<void> {
        const payload = Buffer.from(JSON.stringify(message));
        const options: amqp.Options.Publish = {
            persistent: true,
            messageId: message.job_id,
            correlationId: message.correlation_id,
        };

        return new Promise((resolve, reject) => {
            this.channel.publish(exchange, routingKey, payload, options, (err) => {
                if (err) {
                    this.logger.error(`Failed to publish event for job ${message.job_id}: ${err.message}`);
                    reject(err);
                } else {
                    resolve();
                }
            });
        });
    }
}
