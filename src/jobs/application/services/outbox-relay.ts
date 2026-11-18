import type {
  OutboxBatchResult,
  OutboxStore,
  PendingOutboxMessage,
} from '../../domain/ports/outbox-store.port';
import type { JobPublisher } from '../../domain/ports/job-publisher.port';
import type { OutboxRelayConfig } from '../../../shared/config/outbox-relay.config';

export class OutboxRelay {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private running = false;
  private stopping = false;

  constructor(
    private readonly store: OutboxStore,
    private readonly publisher: JobPublisher,
    private readonly config: OutboxRelayConfig,
    private readonly logger: Pick<Console, 'error'> = console,
  ) {}

  start(): void {
    if (this.running) {
      return;
    }

    this.running = true;
    this.stopping = false;
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.stopping = true;

    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    const inFlight = this.inFlight;

    if (inFlight !== null) {
      await inFlight;
    }
  }

  async runOnce(): Promise<OutboxBatchResult> {
    return this.store.publishPendingBatch(
      {
        limit: this.config.batchSize,
        maxAttempts: this.config.maxAttempts,
      },
      (message) => this.publish(message),
    );
  }

  private publish(message: PendingOutboxMessage): Promise<void> {
    if (message.eventType === 'JobQueued') {
      return this.publisher.publishJobQueued(message.payload, {
        messageId: message.id,
        attempt: message.attempt,
      });
    }

    return this.publisher.publishOcrCompleted(message.payload, {
      messageId: message.id,
    });
  }

  private schedule(delayMs: number): void {
    if (this.stopping) {
      return;
    }

    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
  }

  private async tick(): Promise<void> {
    this.timer = null;

    if (this.stopping) {
      return;
    }

    const run = this.executeOnce();
    this.inFlight = run;

    try {
      await run;
    } finally {
      if (this.inFlight === run) {
        this.inFlight = null;
      }
    }

    if (!this.stopping) {
      this.schedule(this.config.pollIntervalMs);
    }
  }

  private async executeOnce(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Outbox relay batch failed: ${message}`);
    }
  }
}
