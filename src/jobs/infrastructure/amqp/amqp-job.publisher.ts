import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import * as amqp from 'amqplib';
import type {
  JobPublisher,
  PublishJobQueuedOptions,
  PublishOcrCompletedOptions,
} from '../../domain/ports/job-publisher.port';
import type { JobQueuedMessage } from '../../domain/messages/job-queued.message';
import type { OcrCompletedMessage } from '../../domain/messages/ocr-completed.message';
import type { ConnectAmqpOptions } from './amqp-connection';
import { connectAmqpWithRetry } from './amqp-connection';
import { AMQP_TOPOLOGY, declareTopology } from './amqp-topology';
import { outboxPublishDuration } from '../../../shared/observability/relay-metrics';

const DEFAULT_PUBLISH_TIMEOUT_MS = 5000;

export interface AmqpPublisherSession {
  connection?: amqp.ChannelModel;
  channel: amqp.ConfirmChannel;
}

type EventSource = {
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
};

@Injectable()
export class AmqpJobPublisher implements JobPublisher, OnApplicationShutdown {
  private currentChannel: amqp.ConfirmChannel | null;
  private currentConnection?: amqp.ChannelModel;
  private reconnecting: Promise<amqp.ConfirmChannel> | null = null;
  private closed = false;

  constructor(
    channel: amqp.ConfirmChannel,
    connection?: amqp.ChannelModel,
    private readonly publishTimeoutMs = DEFAULT_PUBLISH_TIMEOUT_MS,
    private readonly reconnectSession?: () => Promise<AmqpPublisherSession>,
    private readonly onConnectionWarning?: (message: string) => void,
  ) {
    this.currentChannel = channel;
    this.currentConnection = connection;
    this.attachSessionListeners(channel, connection);
  }

  static async connect(
    url: string,
    publishTimeoutMs = DEFAULT_PUBLISH_TIMEOUT_MS,
    connectOptions: ConnectAmqpOptions = {},
    onConnectionWarning?: (message: string) => void,
  ): Promise<AmqpJobPublisher> {
    const openSession = async (): Promise<AmqpPublisherSession> => {
      const connection = await connectAmqpWithRetry(url, connectOptions);

      try {
        const channel = await connection.createConfirmChannel();

        try {
          await declareTopology(channel);
          return { connection, channel };
        } catch (error) {
          await channel.close().catch(() => undefined);
          throw error;
        }
      } catch (error) {
        await connection.close().catch(() => undefined);
        throw error;
      }
    };

    const initial = await openSession();

    return new AmqpJobPublisher(
      initial.channel,
      initial.connection,
      publishTimeoutMs,
      openSession,
      onConnectionWarning,
    );
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.closed) {
      return;
    }

    this.closed = true;
    const channel = this.currentChannel;
    const connection = this.currentConnection;
    this.currentChannel = null;
    this.currentConnection = undefined;

    await channel?.close().catch(() => undefined);
    await connection?.close().catch(() => undefined);
  }

  async publishJobQueued(
    message: JobQueuedMessage,
    options: PublishJobQueuedOptions,
  ): Promise<void> {
    const channel = await this.ensureChannel();
    const payload = Buffer.from(JSON.stringify(message));
    const publishOptions: amqp.Options.Publish = {
      persistent: true,
      contentType: 'application/json',
      messageId: options.messageId,
      correlationId: message.correlation_id,
      headers: {
        ...options.traceContext,
        'x-attempt': options.attempt,
      },
    };

    if (options.attempt > 1) {
      await this.publishWithConfirmation((callback) =>
        channel.sendToQueue(
          AMQP_TOPOLOGY.retryQueue,
          payload,
          publishOptions,
          callback,
        ),
      );
      return;
    }

    await this.publishWithConfirmation((callback) =>
      channel.publish(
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
    const channel = await this.ensureChannel();
    const payload = Buffer.from(JSON.stringify(message));
    const publishOptions: amqp.Options.Publish = {
      persistent: true,
      contentType: 'application/json',
      messageId: options.messageId,
      correlationId: message.correlation_id,
      type: 'OcrCompleted',
      headers: {
        ...options.traceContext,
        'x-schema-version': 1,
      },
    };

    await this.publishWithConfirmation((callback) =>
      channel.publish(
        AMQP_TOPOLOGY.eventsExchange,
        AMQP_TOPOLOGY.completedRoutingKey,
        payload,
        publishOptions,
        callback,
      ),
    );
  }

  private async ensureChannel(): Promise<amqp.ConfirmChannel> {
    if (this.closed) {
      throw new Error('AMQP publisher is closed');
    }

    if (this.currentChannel !== null) {
      return this.currentChannel;
    }

    if (!this.reconnectSession) {
      throw new Error(
        'AMQP channel is closed and no reconnect factory is configured',
      );
    }

    if (this.reconnecting === null) {
      const reconnect = this.reconnectSession;
      const attempt = reconnect()
        .then(({ connection, channel }) => {
          if (this.closed) {
            void channel.close().catch(() => undefined);
            void connection?.close().catch(() => undefined);
            throw new Error('AMQP publisher closed during reconnect');
          }

          this.currentChannel = channel;
          this.currentConnection = connection;
          this.attachSessionListeners(channel, connection);
          return channel;
        })
        .finally(() => {
          if (this.reconnecting === attempt) {
            this.reconnecting = null;
          }
        });

      this.reconnecting = attempt;
    }

    return this.reconnecting;
  }

  private attachSessionListeners(
    channel: amqp.ConfirmChannel,
    connection?: amqp.ChannelModel,
  ): void {
    const channelSource = channel as unknown as EventSource;
    const connectionSource = connection as unknown as EventSource | undefined;

    if (typeof channelSource.on === 'function') {
      channelSource.on('error', (error: unknown) => {
        if (!this.closed) {
          const reason = error instanceof Error ? error.message : String(error);
          this.onConnectionWarning?.(`AMQP confirm channel error: ${reason}`);
        }
      });
      channelSource.on('close', () => {
        this.invalidateSession(channel, connection, 'AMQP confirm channel closed unexpectedly');
      });
    }

    if (connectionSource && typeof connectionSource.on === 'function') {
      connectionSource.on('error', (error: unknown) => {
        if (!this.closed) {
          const reason = error instanceof Error ? error.message : String(error);
          this.onConnectionWarning?.(`AMQP connection error: ${reason}`);
        }
      });
      connectionSource.on('close', () => {
        this.invalidateSession(channel, connection, 'AMQP connection closed unexpectedly');
      });
    }
  }

  private invalidateSession(
    channel: amqp.ConfirmChannel,
    connection: amqp.ChannelModel | undefined,
    reason: string,
  ): void {
    if (this.closed) {
      return;
    }

    if (
      this.currentChannel !== channel &&
      (connection === undefined || this.currentConnection !== connection)
    ) {
      return;
    }

    const staleChannel = this.currentChannel;
    const staleConnection = this.currentConnection;
    this.currentChannel = null;
    this.currentConnection = undefined;
    this.onConnectionWarning?.(
      `${reason}; next publish will establish a new session`,
    );

    void staleChannel?.close().catch(() => undefined);
    void staleConnection?.close().catch(() => undefined);
  }

  private publishWithConfirmation(
    publish: (callback: (error: unknown) => void) => boolean,
  ): Promise<void> {
    const stopTimer = outboxPublishDuration.startTimer();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: unknown): void => {
        if (settled) {
          return;
        }

        settled = true;
        stopTimer({ outcome: error ? 'error' : 'success' });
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
