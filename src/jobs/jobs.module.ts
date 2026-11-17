import { Module } from '@nestjs/common';
import { getDataSourceToken, TypeOrmModule } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { CreateJobUseCase } from './application/use-cases/create-job.use-case';
import { GetJobResultUseCase } from './application/use-cases/get-job-result.use-case';
import { GetJobStatusUseCase } from './application/use-cases/get-job-status.use-case';
import { ProcessJobUseCase } from './application/use-cases/process-job.use-case';
import { ARTIFACT_STORAGE } from './domain/ports/artifact-storage.port';
import { JOB_PUBLISHER } from './domain/ports/job-publisher.port';
import { JOB_REPOSITORY } from './domain/ports/job-repository.port';
import { OCR_ENGINE } from './domain/ports/ocr-engine.port';
import { InMemoryArtifactStorage } from './infrastructure/in-memory/in-memory-artifact-storage';
import { InMemoryJobPublisher } from './infrastructure/in-memory/in-memory-job.publisher';
import { InMemoryJobRepository } from './infrastructure/in-memory/in-memory-job.repository';
import { UnavailableOcrEngine } from './infrastructure/in-memory/unavailable-ocr-engine';
import { PostgresJobRepository } from './infrastructure/persistence/postgres/postgres-job.repository';
import { buildDataSourceOptions } from '../shared/config/database-options';

const databaseUrl = process.env.DATABASE_URL;

@Module({
  imports: databaseUrl
    ? [TypeOrmModule.forRoot(buildDataSourceOptions(databaseUrl))]
    : [],
  providers: [
    InMemoryJobRepository,
    InMemoryJobPublisher,
    InMemoryArtifactStorage,
    UnavailableOcrEngine,
    {
      provide: JOB_REPOSITORY,
      useFactory: (
        inMemoryRepository: InMemoryJobRepository,
        dataSource?: DataSource,
      ) =>
        dataSource
          ? new PostgresJobRepository(dataSource)
          : inMemoryRepository,
      inject: [
        InMemoryJobRepository,
        { token: getDataSourceToken(), optional: true },
      ],
    },
    {
      provide: JOB_PUBLISHER,
      useExisting: InMemoryJobPublisher,
    },
    {
      provide: ARTIFACT_STORAGE,
      useExisting: InMemoryArtifactStorage,
    },
    {
      provide: OCR_ENGINE,
      useExisting: UnavailableOcrEngine,
    },
    {
      provide: CreateJobUseCase,
      useFactory: (
        jobRepository: ConstructorParameters<typeof CreateJobUseCase>[0],
      ) => new CreateJobUseCase(jobRepository),
      inject: [JOB_REPOSITORY],
    },
    {
      provide: GetJobStatusUseCase,
      useFactory: (
        jobRepository: ConstructorParameters<typeof GetJobStatusUseCase>[0],
      ) => new GetJobStatusUseCase(jobRepository),
      inject: [JOB_REPOSITORY],
    },
    {
      provide: GetJobResultUseCase,
      useFactory: (
        jobRepository: ConstructorParameters<typeof GetJobResultUseCase>[0],
      ) => new GetJobResultUseCase(jobRepository),
      inject: [JOB_REPOSITORY],
    },
    {
      provide: ProcessJobUseCase,
      useFactory: (
        jobRepository: ConstructorParameters<typeof ProcessJobUseCase>[0],
        artifactStorage: ConstructorParameters<typeof ProcessJobUseCase>[1],
        ocrEngine: ConstructorParameters<typeof ProcessJobUseCase>[2],
      ) =>
        new ProcessJobUseCase(jobRepository, artifactStorage, ocrEngine),
      inject: [JOB_REPOSITORY, ARTIFACT_STORAGE, OCR_ENGINE],
    },
  ],
  exports: [
    CreateJobUseCase,
    GetJobStatusUseCase,
    GetJobResultUseCase,
    ProcessJobUseCase,
    JOB_REPOSITORY,
    JOB_PUBLISHER,
    ARTIFACT_STORAGE,
    OCR_ENGINE,
  ],
})
export class JobsModule {}
