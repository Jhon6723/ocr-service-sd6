import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { RequireScope, ScopeGuard } from '../auth/scope.guard';
import { JobRejectedError, OcrStore } from './ocr.store';
import { CreateJobRequest, JobStatus, OcrJob } from './ocr.types';

function toStatusView(job: OcrJob) {
  return {
    job_id: job.id,
    status: job.status,
    error_code: job.errorCode,
    error_message: job.errorMessage,
    created_at: job.createdAt,
    updated_at: job.updatedAt,
  };
}

/**
 * New-model API surface of the mock OCR service.
 * Consumed only by the ACL — never by the monolith directly.
 */
@Controller('v1/ocr')
@UseGuards(ScopeGuard)
@RequireScope('ocr')
export class OcrController {
  constructor(private readonly store: OcrStore) {}

  @Post('jobs')
  @HttpCode(202)
  createJob(@Body() body: CreateJobRequest) {
    try {
      const job = this.store.createJob(body);
      return { job_id: job.id, status: job.status };
    } catch (e) {
      if (e instanceof JobRejectedError) {
        throw new HttpException(
          { error: { code: e.code, message: e.message } },
          e.httpStatus,
        );
      }
      throw e;
    }
  }

  @Get('jobs/:id')
  getJob(@Param('id') id: string) {
    const job = this.store.getJob(id);
    if (!job) {
      throw new NotFoundException({
        error: { code: 'JOB_NOT_FOUND', message: `No job with id ${id}` },
      });
    }
    return toStatusView(job);
  }

  @Get('jobs/:id/result')
  getResult(@Param('id') id: string) {
    const job = this.store.getJob(id);
    if (!job) {
      throw new NotFoundException({
        error: { code: 'JOB_NOT_FOUND', message: `No job with id ${id}` },
      });
    }
    if (job.status === JobStatus.Failed) {
      throw new HttpException(
        {
          error: {
            code: job.errorCode,
            message: job.errorMessage,
          },
        },
        422,
      );
    }
    if (job.status !== JobStatus.Succeeded || !job.result) {
      throw new HttpException(
        {
          error: {
            code: 'JOB_NOT_READY',
            message: `Job ${id} is ${job.status}`,
          },
        },
        409,
      );
    }
    return { job_id: job.id, status: job.status, ...job.result };
  }
}
