import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { CreateJobUseCase } from '../application/use-cases/create-job.use-case';
import { GetJobResultUseCase } from '../application/use-cases/get-job-result.use-case';
import { GetJobStatusUseCase } from '../application/use-cases/get-job-status.use-case';
import { JwtScopeGuard } from './auth/jwt-scope.guard';
import { RequiredScope } from './auth/required-scope.decorator';
import {
  resolveCorrelationId,
} from '../../shared/logging/correlation-id';
import {
  getLogContext,
  updateLogContext,
} from '../../shared/logging/log-context';
import { parseCreateJobBody } from './dto/create-job.dto';
import { JobNotFoundError } from '../application/errors/job-not-found.error';
import { isJobId } from './job-id';
import type {
  CreateJobResponse,
  JobResultResponse,
  JobStatusResponse,
} from './dto/job-response.dto';
import { JobsExceptionFilter } from './jobs.exception-filter';
import {
  toCreateJobResponse,
  toJobResultResponse,
  toJobStatusResponse,
} from './mappers/job-response.mapper';

@Controller('v1/ocr/jobs')
@UseFilters(JobsExceptionFilter)
@UseGuards(JwtScopeGuard)
@RequiredScope('ocr')
export class JobsController {
  private readonly logger = new Logger(JobsController.name);

  constructor(
    private readonly createJobUseCase: CreateJobUseCase,
    private readonly getJobStatusUseCase: GetJobStatusUseCase,
    private readonly getJobResultUseCase: GetJobResultUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async create(@Body() body: unknown): Promise<CreateJobResponse> {
    const dto = parseCreateJobBody(body);
    const correlationId = resolveCorrelationId(
      dto.correlationId,
      getLogContext()?.correlationId,
    );

    updateLogContext({ correlationId });

    const result = await this.createJobUseCase.execute({
      artifactRef: dto.artifactRef,
      options: dto.options,
      metadata: dto.metadata,
      externalReference: dto.externalReference,
      correlationId,
    });

    updateLogContext({ jobId: result.jobId });
    this.logger.log(`OCR job ${result.jobId} created`);

    return toCreateJobResponse(result);
  }

  @Get(':id/result')
  async result(@Param('id') id: string): Promise<JobResultResponse> {
    updateLogContext({ jobId: id });
    this.logger.log(`OCR result requested for job ${id}`);

    if (!isJobId(id)) {
      throw new JobNotFoundError(id);
    }

    const result = await this.getJobResultUseCase.execute({ jobId: id });

    return toJobResultResponse(result);
  }

  @Get(':id')
  async status(@Param('id') id: string): Promise<JobStatusResponse> {
    updateLogContext({ jobId: id });
    this.logger.log(`OCR status requested for job ${id}`);

    if (!isJobId(id)) {
      throw new JobNotFoundError(id);
    }

    const result = await this.getJobStatusUseCase.execute({ jobId: id });

    return toJobStatusResponse(result);
  }
}
