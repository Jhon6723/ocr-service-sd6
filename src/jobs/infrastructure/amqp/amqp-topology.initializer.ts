import { Injectable, Logger, Inject } from '@nestjs/common';
import * as amqp from 'amqplib';
import { declareTopology } from './amqp-topology';

@Injectable()
export class AmqpTopologyInitializer {
  private readonly logger = new Logger(AmqpTopologyInitializer.name);

  constructor(
    @Inject('AMQP_CHANNEL') private readonly channel: amqp.Channel,
  ) {}

  async setupTopology(): Promise<void> {
    this.logger.log(
      'Setting up RabbitMQ exchanges, quorum queues and DLX topology...',
    );
    await declareTopology(this.channel);
    this.logger.log('RabbitMQ topology successfully initialized.');
  }
}
