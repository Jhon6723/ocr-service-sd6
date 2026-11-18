import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import * as amqp from 'amqplib';
import type {
  JobPublisher,
  PublishJobQueuedOptions,
  PublishOcrCompletedOptions,
} from '../../domain/ports/job-publisher.port';
import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';
import { AMQP_TOPOLOGY, declareTopology } from './amqp-topology';

const DEFAULT_PUBLISH_TIMEOUT_MS = 5000;

@Injectable()
export class AmqpJobPublisher implements JobPublisher, OnApplicationShutdown {
  private closed = false;

  constructor(
    private readonly channel: amqp.ConfirmChannel,
    private readonly connection?: amqp.ChannelModel,
    private readonly publishTimeoutMs = DEFAULT_PUBLISH_TIMEOUT_MS,
  ) {}

  static async connect(
    url: string,
    publishTimeoutMs = DEFAULT_PUBLISH_TIMEOUT_MS,
  ): Promise<AmqpJobPublisher> {
    const connection = await amqp.connect(url);

    try {
      const channel = await connection.createConfirmChannel();

      try {
        await declareTopology(channel);
        return new AmqpJobPublisher(channel, connection, publishTimeoutMs);
      } catch (error) {
        await channel.close().catch(() => undefined);
        throw error;
      }
    } catch (error) {
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.closed) {
      return;
    }

    this.closed = true;
    await this.channel.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }

  async publishJobQueued(
    message: JobQueuedMessage,
    options: PublishJobQueuedOptions,
  ): Promise<void> {
    const payload = Buffer.from(JSON.stringify(message));
    const publishOptions: amqp.Options.Publish = {
      persistent: true,
      contentType: 'application/json',
      messageId: options.messageId,
      correlationId: message.correlation_id,
      headers: {
        'x-attempt': options.attempt,
      },
    };

    if (options.attempt > 1) {
      await this.publishWithConfirmation((callback) =>
        this.channel.sendToQueue(
          AMQP_TOPOLOGY.retryQueue,
          payload,
          publishOptions,
          callback,
        ),
      );
      return;
    }

    await this.publishWithConfirmation((callback) =>
      this.channel.publish(
        AMQP_TOPOLOGY.jobsExchange,
        AMQP_TOPOLOGY.jobQueuedRoutingKey,
        payload,
        publishOptions,
        callback,
      ),
    );
  }

  async publishOcrCompleted(
    message: OcrCompletedMessage,
    options: PublishOcrCompletedOptions,
  ): Promise<void> {
    const payload = Buffer.from(JSON.stringify(message));
    const publishOptions: amqp.Options.Publish = {
      persistent: true,
      contentType: 'application/json',
      messageId: options.messageId,
      correlationId: message.correlation_id,
      type: 'OcrCompleted',
      headers: {
        'x-schema-version': 1,
      },
    };

    await this.publishWithConfirmation((callback) =>
      this.channel.publish(
        AMQP_TOPOLOGY.eventsExchange,
        AMQP_TOPOLOGY.completedRoutingKey,
        payload,
        publishOptions,
        callback,
      ),
    );
  }

  private publishWithConfirmation(
    publish: (callback: (error: unknown) => void) => boolean,
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown): void => {
        if (settled) {
          return;
        }

        settled = true;
        clearTimeout(timer);

        if (error) {
          reject(error);
          return;
        }

        resolve();
      };
      const timer = setTimeout(() => {
        finish(
          new Error(
            `RabbitMQ publish confirmation timed out after ${this.publishTimeoutMs} ms`,
          ),
        );
      }, this.publishTimeoutMs);

      try {
        publish((error) => finish(error ?? undefined));
      } catch (error) {
        finish(error);
      }
    });
  }
}
