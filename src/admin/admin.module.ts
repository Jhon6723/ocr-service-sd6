import { Module } from '@nestjs/common';
import { DlqRedrive } from './dlq-redrive';
import { StaleJobsAdmin } from './stale-jobs';

@Module({
  providers: [StaleJobsAdmin, DlqRedrive],
  exports: [StaleJobsAdmin, DlqRedrive],
})
export class AdminModule {}
