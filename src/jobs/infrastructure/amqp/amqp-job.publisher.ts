import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import * as amqp from 'amqplib';
import type { JobPublisher } from '../../domain/ports/job-publisher.port';
import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';

@Injectable()
export class AmqpJobPublisher implements JobPublisher, OnApplicationShutdown {
    private readonly logger = new Logger(AmqpJobPublisher.name);

    constructor(
        private readonly channel: amqp.ConfirmChannel,
        private readonly connection?: amqp.ChannelModel,
    ) {}

    /**
     * Crea un publisher con su propia conexion y canal de confirmacion.
     * Canal dedicado: publicar y consumir en canales separados es la practica
     * recomendada, y el confirm channel habilita publisher confirms.
     */
    static async connect(url: string): Promise<AmqpJobPublisher> {
        const connection = await amqp.connect(url);
        const channel = await connection.createConfirmChannel();
        return new AmqpJobPublisher(channel, connection);
    }

    async onApplicationShutdown(): Promise<void> {
        await this.channel.close().catch(() => undefined);
        await this.connection?.close().catch(() => undefined);
    }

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
