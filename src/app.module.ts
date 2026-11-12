import { Module } from '@nestjs/common';
import { JobsPresentationModule } from './jobs/presentation/jobs-presentation.module';
import { HealthModule } from './shared/config/health.module';

@Module({
  imports: [HealthModule, JobsPresentationModule],
})
export class AppModule {}
