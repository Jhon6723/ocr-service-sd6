import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import * as amqp from 'amqplib';
import { JobNotFoundError } from '../jobs/application/errors/job-not-found.error';
import { JobNotProcessableError } from '../jobs/application/errors/job-not-processable.error';
import type { ProcessJobCommand } from '../jobs/application/use-cases/process-job.use-case';
import { ProcessJobUseCase } from '../jobs/application/use-cases/process-job.use-case';
import { AMQP_TOPOLOGY } from '../jobs/infrastructure/amqp/amqp-topology';
import { AmqpTopologyInitializer } from '../jobs/infrastructure/amqp/amqp-topology.initializer';
import { resolveCorrelationId } from '../shared/logging/correlation-id';
import { runWithLogContext } from '../shared/logging/log-context';
import { PoisonMessageError } from './poison-message.error';
import { ocrJobTransitions } from '../shared/observability/worker-metrics';
import { propagation, ROOT_CONTEXT, SpanKind, trace, SpanStatusCode } from '@opentelemetry/api';

type EventSource = {
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
};

@Injectable()
export class AmqpConsumer implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AmqpConsumer.name);
  private isShuttingDown = false;
  private connectionLost = false;
  private activeConsumerTag: string | null = null;
  private inFlight: Promise<void> | null = null;
  private disconnectListener: (() => void) | null = null;
  private disconnectNotified = false;

  constructor(
    @Inject('AMQP_CHANNEL') private readonly channel: amqp.Channel,
    private readonly processJobUseCase: ProcessJobUseCase,
    private readonly topologyInitializer: AmqpTopologyInitializer,
    @Optional()
    @Inject('AMQP_CONNECTION')
    private readonly connection?: amqp.ChannelModel,
  ) {}

  async onModuleInit(): Promise<void> {
    this.attachLifecycleListeners();
    await this.topologyInitializer.setupTopology();
    await this.startConsuming();
  }

  onUnexpectedDisconnect(listener: () => void): void {
    this.disconnectListener = listener;

    if (this.connectionLost && !this.disconnectNotified) {
      void this.drainAndNotifyDisconnect();
    }
  }

  async startConsuming(): Promise<void> {
    await this.channel.prefetch(1);

    const { consumerTag } = await this.channel.consume(
      AMQP_TOPOLOGY.jobsQueue,
      (msg) => {
        if (!msg || this.isShuttingDown) {
          return;
        }

        const run = this.handleMessage(msg);
        this.inFlight = run;
        void run.then(
          () => this.clearInFlight(run),
          () => this.clearInFlight(run),
        );
      },
      { noAck: false },
    );

    this.activeConsumerTag = consumerTag;
    this.logger.log(
      `AmqpConsumer listening on ${AMQP_TOPOLOGY.jobsQueue} with prefetch 1`,
    );
  }

  async onApplicationShutdown(): Promise<void> {
    this.logger.log('Graceful shutdown: stopping AMQP consumer...');
    this.isShuttingDown = true;

    if (this.activeConsumerTag) {
      await this.channel
        .cancel(this.activeConsumerTag)
        .catch(() => undefined);
      this.logger.log('AMQP consumer cancelled safely.');
    }

    const inFlight = this.inFlight;

    if (inFlight !== null) {
      await inFlight;
    }

    await this.channel.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }

  private async handleMessage(msg: amqp.ConsumeMessage): Promise<void> {
    const headers = msg.properties.headers ?? {};
    const carrier: Record<string, string> = {};

    for (const key of ['traceparent', 'tracestate']) {
      const value: unknown = headers[key];
      if (typeof value === 'string') {
        carrier[key] = value;
      }
    }

    const parent = propagation.extract(ROOT_CONTEXT, carrier);

    await trace.getTracer('ocr-worker').startActiveSpan(
      'OCR process job',
      { kind: SpanKind.CONSUMER },
      parent,
      async (span) => {
        try {
          await this.processMessage(msg);
        } catch (error) {
          span.recordException(error instanceof Error ? error : String(error));
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  private async processMessage(msg: amqp.ConsumeMessage): Promise<void> {
    let parsed: unknown;

    try {
      parsed = JSON.parse(msg.content.toString());
    } catch (error) {
      await runWithLogContext(
        { correlationId: resolveCorrelationId() },
        async () => {
          this.logger.error(
            `Rejecting unprocessable message: ${(error as Error).message}`,
          );
          this.channel.nack(msg, false, false);
        },
      );
      return;
    }

    const content =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as { job_id?: unknown; correlation_id?: unknown })
        : {};
    const correlationId = resolveCorrelationId(
      typeof content.correlation_id === 'string'
        ? content.correlation_id
        : undefined,
    );
    const contextJobId =
      typeof content.job_id === 'string' && content.job_id.trim().length > 0
        ? content.job_id
        : undefined;

    await runWithLogContext(
      { correlationId, jobId: contextJobId },
      async () => {
        let command: ProcessJobCommand;

        try {
          command = this.parseMessage(msg, parsed);
        } catch (error) {
          this.logger.error(
            `Rejecting unprocessable message: ${(error as Error).message}`,
          );
          this.channel.nack(msg, false, false);
          return;
        }

        try {
          this.logger.log(
            `Processing job ${command.jobId} (attempt ${command.attempt}, messageId ${command.messageId})`,
          );

          const result = await this.processJobUseCase.execute(command);

          if (result.outcome === 'succeeded') {
            ocrJobTransitions.inc({
              transition: 'succeeded',
              error_code: 'none',
            });
          }

          if (
            result.outcome === 'retry' ||
            result.outcome === 'failed' ||
            result.outcome === 'dead_lettered'
          ) {
            trace.getActiveSpan()?.setStatus({
              code: SpanStatusCode.ERROR,
              message: result.outcome,
            });
          }

          switch (result.outcome) {
            case 'succeeded':
            case 'already_succeeded':
              if (this.safeAck(msg)) {
                this.logger.log(
                  `Job ${command.jobId} ${result.outcome} and acknowledged.`,
                );
              }
              break;
            case 'retry':
              ocrJobTransitions.inc({
                transition: 'retried',
                error_code: result.errorCode ?? 'unknown',
              });

              if (this.safeAck(msg)) {
                this.logger.warn(
                  `Job ${command.jobId} had a transient failure; the outbox row is committed and the relay will publish the retry.`,
                );
              }
              break;
            case 'duplicate':
              if (this.safeAck(msg)) {
                this.logger.warn(
                  `Duplicate messageId ${command.messageId} for job ${command.jobId}; acknowledged without rerunning OCR.`,
                );
              }
              break;
            case 'failed':
              if (this.safeNack(msg)) {
                ocrJobTransitions.inc({
                  transition: 'dead_lettered',
                  error_code: result.errorCode ?? 'unknown',
                });
                this.logger.error(
                  `Job ${command.jobId} failed permanently; nacked to the DLQ.`,
                );
              }
              break;
            case 'dead_lettered':
              if (this.safeNack(msg)) {
                ocrJobTransitions.inc({
                  transition: 'dead_lettered',
                  error_code: result.errorCode ?? 'unknown',
                });
                this.logger.error(
                  `Job ${command.jobId} exhausted its attempts; nacked to the DLQ.`,
                );
              }
              break;
          }
        } catch (error) {
          if (
            error instanceof JobNotFoundError ||
            error instanceof JobNotProcessableError
          ) {
            this.safeNack(msg);
            this.logger.error(
              `Message for job ${command.jobId} rejected permanently: ${error.message}`,
            );
            return;
          }

          this.logger.error(
            `Unexpected error processing job ${command.jobId}; message sent to the retry queue for backoff: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          this.retryWithBackoff(msg);
        }
      },
    );
  }

  private retryWithBackoff(msg: amqp.ConsumeMessage): void {
    try {
      this.channel.sendToQueue(AMQP_TOPOLOGY.retryQueue, msg.content, {
        persistent: true,
        contentType: msg.properties.contentType,
        contentEncoding: msg.properties.contentEncoding,
        messageId: msg.properties.messageId,
        correlationId: msg.properties.correlationId,
        type: msg.properties.type,
        headers: msg.properties.headers,
        timestamp: msg.properties.timestamp,
      });
      this.channel.ack(msg);
    } catch (error) {
      // Sin el ack el broker reentrega el mensaje original al recuperarse la
      // conexión; si la republicación ya llegó, la deduplicación por
      // messageId absorbe el duplicado.
      this.logger.error(
        `Failed to republish message to the retry queue: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private parseMessage(
    msg: amqp.ConsumeMessage,
    content: unknown,
  ): ProcessJobCommand {
    if (typeof content !== 'object' || content === null) {
      throw new PoisonMessageError('AMQP message body must be a JSON object');
    }

    const jobId = (content as { job_id?: unknown }).job_id;

    if (typeof jobId !== 'string' || jobId.trim().length === 0) {
      throw new PoisonMessageError(
        'AMQP message is missing a valid job_id',
      );
    }

    const messageId = msg.properties.messageId;

    if (typeof messageId !== 'string' || messageId.trim().length === 0) {
      throw new PoisonMessageError('AMQP message is missing messageId');
    }

    return {
      jobId: jobId.trim(),
      messageId,
      attempt: this.readAttempt(msg.properties.headers?.['x-attempt']),
    };
  }

  private readAttempt(value: unknown): number {
    if (value === undefined) {
      return 1;
    }

    const attempt = typeof value === 'number' ? value : Number(value);

    if (!Number.isInteger(attempt) || attempt < 1) {
      throw new PoisonMessageError(
        'AMQP message has an invalid x-attempt header',
      );
    }

    return attempt;
  }

  private clearInFlight(run: Promise<void>): void {
    if (this.inFlight === run) {
      this.inFlight = null;
    }
  }

  private safeAck(msg: amqp.ConsumeMessage): boolean {
    try {
      this.channel.ack(msg);
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Failed to acknowledge message on AMQP channel (${reason}); deduplication will absorb redelivery.`,
      );
      return false;
    }
  }

  private safeNack(msg: amqp.ConsumeMessage): boolean {
    try {
      this.channel.nack(msg, false, false);
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Failed to nack message on AMQP channel (${reason}).`);
      return false;
    }
  }

  private attachLifecycleListeners(): void {
    const channelSource = this.channel as unknown as EventSource;
    const connectionSource = this.connection as unknown as
      | EventSource
      | undefined;

    if (typeof channelSource.on === 'function') {
      channelSource.on('error', (error: unknown) => {
        if (!this.isShuttingDown) {
          const reason = error instanceof Error ? error.message : String(error);
          this.logger.error(`AMQP consumer channel error: ${reason}`);
        }
      });
      channelSource.on('close', () => {
        this.handleUnexpectedClose('AMQP consumer channel closed unexpectedly');
      });
    }

    if (connectionSource && typeof connectionSource.on === 'function') {
      connectionSource.on('error', (error: unknown) => {
        if (!this.isShuttingDown) {
          const reason = error instanceof Error ? error.message : String(error);
          this.logger.error(`AMQP consumer connection error: ${reason}`);
        }
      });
      connectionSource.on('close', () => {
        this.handleUnexpectedClose(
          'AMQP consumer connection closed unexpectedly',
        );
      });
    }
  }

  private handleUnexpectedClose(reason: string): void {
    if (this.isShuttingDown || this.connectionLost) {
      return;
    }

    this.connectionLost = true;
    this.activeConsumerTag = null;
    this.logger.error(
      `${reason}; draining in-flight job before terminating for recovery.`,
    );
    void this.drainAndNotifyDisconnect();
  }

  private async drainAndNotifyDisconnect(): Promise<void> {
    if (this.disconnectNotified || !this.disconnectListener) {
      return;
    }

    this.disconnectNotified = true;
    const inFlight = this.inFlight;

    if (inFlight !== null) {
      await inFlight.catch(() => undefined);
    }

    this.disconnectListener();
  }
}
