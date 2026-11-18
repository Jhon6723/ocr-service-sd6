import { Module } from '@nestjs/common';
import { CreateJobUseCase } from './application/use-cases/create-job.use-case';
import { GetJobResultUseCase } from './application/use-cases/get-job-result.use-case';
import { GetJobStatusUseCase } from './application/use-cases/get-job-status.use-case';
import { ProcessJobUseCase } from './application/use-cases/process-job.use-case';
import { ARTIFACT_STORAGE } from './domain/ports/artifact-storage.port';
import { JOB_PUBLISHER } from './domain/ports/job-publisher.port';
import { JOB_REPOSITORY } from './domain/ports/job-repository.port';
import { OCR_ENGINE } from './domain/ports/ocr-engine.port';
import { InMemoryArtifactStorage } from './infrastructure/in-memory/in-memory-artifact-storage';
import { AmqpJobPublisher } from './infrastructure/amqp/amqp-job.publisher';
import { InMemoryJobPublisher } from './infrastructure/in-memory/in-memory-job.publisher';
import { InMemoryJobRepository } from './infrastructure/in-memory/in-memory-job.repository';
import { UnavailableOcrEngine } from './infrastructure/in-memory/unavailable-ocr-engine';
import { ScribeOcrEngine } from './infrastructure/ocr/scribe-ocr.engine';
import type { OcrEngine } from './domain/ports/ocr-engine.port';

@Module({
  providers: [
    InMemoryJobRepository,
    InMemoryJobPublisher,
    InMemoryArtifactStorage,
    UnavailableOcrEngine,
    {
      provide: JOB_REPOSITORY,
      useExisting: InMemoryJobRepository,
    },
    {
      // Adapter selection: AMQP only when a broker is configured, so the API
      // and the worker share the same code path; tests/dev keep in-memory.
      provide: JOB_PUBLISHER,
      useFactory: (): Promise<AmqpJobPublisher> | InMemoryJobPublisher =>
        process.env.RABBITMQ_URL
          ? AmqpJobPublisher.connect(process.env.RABBITMQ_URL)
          : new InMemoryJobPublisher(),
    },
    {
      provide: ARTIFACT_STORAGE,
      useExisting: InMemoryArtifactStorage,
    },
    {
      // Engine selection: Scribe.js runs in an isolated ESM child process and
      // is only bound when OCR_ENGINE=scribe; tests and dev without the engine
      // keep the unavailable adapter that fails fast with ENGINE_UNAVAILABLE.
      provide: OCR_ENGINE,
      useFactory: (): OcrEngine =>
        process.env.OCR_ENGINE === 'scribe'
          ? new ScribeOcrEngine()
          : new UnavailableOcrEngine(),
    },
    {
      provide: CreateJobUseCase,
      useFactory: (
        jobRepository: ConstructorParameters<typeof CreateJobUseCase>[0],
        jobPublisher: ConstructorParameters<typeof CreateJobUseCase>[1],
      ) => new CreateJobUseCase(jobRepository, jobPublisher),
      inject: [JOB_REPOSITORY, JOB_PUBLISHER],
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
        jobPublisher: ConstructorParameters<typeof ProcessJobUseCase>[3],
      ) =>
        new ProcessJobUseCase(
          jobRepository,
          artifactStorage,
          ocrEngine,
          jobPublisher,
        ),
      inject: [JOB_REPOSITORY, ARTIFACT_STORAGE, OCR_ENGINE, JOB_PUBLISHER],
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
