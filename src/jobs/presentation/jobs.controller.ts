import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
import { parseCreateJobBody } from './dto/create-job.dto';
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
  constructor(
    private readonly createJobUseCase: CreateJobUseCase,
    private readonly getJobStatusUseCase: GetJobStatusUseCase,
    private readonly getJobResultUseCase: GetJobResultUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async create(@Body() body: unknown): Promise<CreateJobResponse> {
    const dto = parseCreateJobBody(body);
    const result = await this.createJobUseCase.execute({
      artifactRef: dto.artifactRef,
      options: dto.options,
      externalReference: dto.externalReference,
      correlationId: dto.correlationId,
    });

    return toCreateJobResponse(result);
  }

  @Get(':id/result')
  async result(@Param('id') id: string): Promise<JobResultResponse> {
    const result = await this.getJobResultUseCase.execute({ jobId: id });

    return toJobResultResponse(result);
  }

  @Get(':id')
  async status(@Param('id') id: string): Promise<JobStatusResponse> {
    const result = await this.getJobStatusUseCase.execute({ jobId: id });

    return toJobStatusResponse(result);
  }
}
