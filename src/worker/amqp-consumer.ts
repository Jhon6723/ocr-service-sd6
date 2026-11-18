import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import * as amqp from 'amqplib';
import { ProcessJobUseCase } from '../jobs/application/use-cases/process-job.use-case';
import { AMQP_TOPOLOGY } from '../jobs/infrastructure/amqp/amqp-topology';
import { AmqpTopologyInitializer } from '../jobs/infrastructure/amqp/amqp-topology.initializer';

@Injectable()
export class AmqpConsumer implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AmqpConsumer.name);
  private isShuttingDown = false;
  private activeConsumerTag: string | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(
    @Inject('AMQP_CHANNEL') private readonly channel: amqp.Channel,
    private readonly processJobUseCase: ProcessJobUseCase,
    private readonly topologyInitializer: AmqpTopologyInitializer,
    @Optional()
    @Inject('AMQP_CONNECTION')
    private readonly connection?: amqp.ChannelModel,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.topologyInitializer.setupTopology();
    await this.startConsuming();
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
    try {
      const content = JSON.parse(msg.content.toString()) as {
        job_id?: unknown;
      };
      const jobId = content.job_id;

      if (typeof jobId !== 'string' || jobId.trim().length === 0) {
        throw new Error('AMQP message is missing a valid job_id');
      }

      const messageId = msg.properties.messageId;

      if (!messageId) {
        throw new Error('AMQP message is missing messageId');
      }

      const attempt = this.readAttempt(
        msg.properties.headers?.['x-attempt'],
      );

      this.logger.log(
        `Processing job ${jobId} (attempt ${attempt}, messageId ${messageId})`,
      );

      const result = await this.processJobUseCase.execute({
        jobId,
        attempt,
        messageId,
      });

      switch (result.outcome) {
        case 'succeeded':
        case 'already_succeeded':
          this.channel.ack(msg);
          this.logger.log(
            `Job ${jobId} ${result.outcome} and acknowledged.`,
          );
          break;
        case 'retry':
          this.channel.ack(msg);
          this.logger.warn(
            `Job ${jobId} had a transient failure; the outbox row is committed and the relay will publish the retry.`,
          );
          break;
        case 'duplicate':
          this.channel.ack(msg);
          this.logger.warn(
            `Duplicate messageId ${messageId} for job ${jobId}; acknowledged without rerunning OCR.`,
          );
          break;
        case 'failed':
          this.channel.nack(msg, false, false);
          this.logger.error(
            `Job ${jobId} failed permanently; nacked to the DLQ.`,
          );
          break;
        case 'dead_lettered':
          this.channel.nack(msg, false, false);
          this.logger.error(
            `Job ${jobId} exhausted its attempts; nacked to the DLQ.`,
          );
          break;
      }
    } catch (error) {
      this.logger.error(
        `Unexpected error consuming message: ${(error as Error).message}`,
      );
      this.channel.nack(msg, false, false);
    }
  }

  private readAttempt(value: unknown): number {
    if (value === undefined) {
      return 1;
    }

    const attempt = typeof value === 'number' ? value : Number(value);

    if (!Number.isInteger(attempt) || attempt < 1) {
      throw new Error('AMQP message has an invalid x-attempt header');
    }

    return attempt;
  }

  private clearInFlight(run: Promise<void>): void {
    if (this.inFlight === run) {
      this.inFlight = null;
    }
  }
}
