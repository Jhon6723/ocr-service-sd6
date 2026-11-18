import { Module } from '@nestjs/common';
import { JobsModule } from '../../jobs/jobs.module';
import { HealthController } from './health.controller';

@Module({
  // JobsModule singleton provides ARTIFACT_STORAGE for the readiness probe.
  imports: [JobsModule],
  controllers: [HealthController],
})
export class HealthModule {}
