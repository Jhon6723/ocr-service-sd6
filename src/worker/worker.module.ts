import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { AmqpInfrastructureModule } from '../jobs/infrastructure/amqp/amqp.module';
import { AmqpConsumer } from './amqp-consumer';

@Module({
  imports: [JobsModule, AmqpInfrastructureModule],
  providers: [AmqpConsumer],
})
export class WorkerModule {}
