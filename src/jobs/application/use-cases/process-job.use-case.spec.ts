import { OcrJob } from '../../domain/entities/ocr-job';
import { JobStatus } from '../../domain/enums/job-status.enum';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import { OcrEngineFailure } from '../../domain/errors/ocr-engine-failure.error';
import type { ArtifactStorage } from '../../domain/ports/artifact-storage.port';
import type { JobRepository } from '../../domain/ports/job-repository.port';
import type { OcrEngine } from '../../domain/ports/ocr-engine.port';
import { JobNotFoundError } from '../errors/job-not-found.error';
import { JobNotProcessableError } from '../errors/job-not-processable.error';
import { ProcessJobUseCase } from './process-job.use-case';

function createJob(overrides: {
  artifactRef?: string | null;
  externalReference?: string | null;
  maxAttempts?: number;
} = {}): OcrJob {
  return OcrJob.create({
    id: 'job-1',
    artifactRef:
      overrides.artifactRef !== undefined
        ? overrides.artifactRef
        : 'documents/sample.pdf',
    options: { language: 'spa' },
    externalReference:
      overrides.externalReference !== undefined
        ? overrides.externalReference
        : 'external-1',
    correlationId: 'correlation-1',
    maxAttempts: overrides.maxAttempts,
  });
}

function queuedJob(overrides: Parameters<typeof createJob>[0] = {}): OcrJob {
  const job = createJob(overrides);
  job.markQueued();
  return job;
}

function succeededJob(): OcrJob {
  const job = queuedJob();
  job.markProcessing();
  job.markSucceeded({
    resultRef: 'existing-result',
    text: 'existing text',
    pageCount: 1,
    warnings: [],
  });
  return job;
}

interface TestContext {
  useCase: ProcessJobUseCase;
  repository: jest.Mocked<JobRepository>;
  storage: jest.Mocked<ArtifactStorage>;
  engine: jest.Mocked<OcrEngine>;
}

function createContext(job: OcrJob | null): TestContext {
  const repository: jest.Mocked<JobRepository> = {
    findById: jest.fn().mockResolvedValue(job),
    save: jest.fn().mockResolvedValue(undefined),
    createWithOutbox: jest.fn().mockResolvedValue(undefined),
    isProcessed: jest.fn().mockResolvedValue(false),
    commitProcessed: jest.fn().mockResolvedValue('applied'),
  };
  const storage: jest.Mocked<ArtifactStorage> = {
    get: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
    put: jest.fn().mockResolvedValue('result-1'),
  };
  const engine: jest.Mocked<OcrEngine> = {
    recognize: jest.fn().mockResolvedValue({
      text: 'recognized text',
      searchablePdf: new Uint8Array([4, 5, 6]),
      pageCount: 2,
      warnings: ['low confidence'],
    }),
  };

  return {
    useCase: new ProcessJobUseCase(repository, storage, engine),
    repository,
    storage,
    engine,
  };
}

function command(
  overrides: Partial<{ jobId: string; attempt: number; messageId: string }> = {},
): { jobId: string; attempt: number; messageId: string } {
  return {
    jobId: 'job-1',
    attempt: 1,
    messageId: 'message-1',
    ...overrides,
  };
}

describe('ProcessJobUseCase', () => {
  it('processes a queued job and commits OcrCompleted', async () => {
    const job = queuedJob();
    const { useCase, repository, storage, engine } = createContext(job);

    const result = await useCase.execute(command({ jobId: ' job-1 ' }));

    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Succeeded,
      outcome: 'succeeded',
      resultRef: 'result-1',
    });
    expect(job.status).toBe(JobStatus.Succeeded);
    expect(job.result).toEqual({
      resultRef: 'result-1',
      text: 'recognized text',
      pageCount: 2,
      warnings: ['low confidence'],
    });
    expect(job.heartbeatAt).toBeInstanceOf(Date);
    expect(storage.get).toHaveBeenCalledWith('documents/sample.pdf');
    expect(engine.recognize).toHaveBeenCalledWith({
      document: new Uint8Array([1, 2, 3]),
      options: { language: 'spa' },
    });
    expect(storage.put).toHaveBeenCalledWith(
      new Uint8Array([4, 5, 6]),
      'application/pdf',
      'outputs/job-1/archive.pdf',
    );
    expect(repository.commitProcessed).toHaveBeenCalledWith({
      job,
      messageId: 'message-1',
      outbox: {
        eventType: 'OcrCompleted',
        payload: {
          job_id: 'job-1',
          artifact_ref: 'documents/sample.pdf',
          result_ref: 'result-1',
          options: { language: 'spa' },
          external_reference: 'external-1',
          correlation_id: 'correlation-1',
          text: 'recognized text',
          page_count: 2,
          language: 'spa',
          created_at: job.createdAt.toISOString(),
        },
      },
    });
    expect(repository.save).not.toHaveBeenCalled();
  });

  it('uses an empty external_reference in OcrCompleted when the job has null', async () => {
    const job = queuedJob({ externalReference: null });
    const { useCase, repository } = createContext(job);

    await useCase.execute(command());

    expect(repository.commitProcessed).toHaveBeenCalledWith(
      expect.objectContaining({
        outbox: expect.objectContaining({
          payload: expect.objectContaining({ external_reference: '' }),
        }),
      }),
    );
  });

  it('marks a permanent error as FAILED without an outbox event', async () => {
    const job = queuedJob();
    const { useCase, repository, engine } = createContext(job);
    engine.recognize.mockRejectedValue(
      new OcrEngineFailure(OcrErrorCode.EncryptedPdf, 'encrypted pdf', false),
    );

    const result = await useCase.execute(command());

    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Failed,
      outcome: 'failed',
      resultRef: null,
      errorCode: OcrErrorCode.EncryptedPdf,
    });
    expect(job.status).toBe(JobStatus.Failed);
    expect(job.errorCode).toBe(OcrErrorCode.EncryptedPdf);
    expect(job.errorMessage).toBe('encrypted pdf');
    expect(repository.commitProcessed).toHaveBeenCalledWith({
      job,
      messageId: 'message-1',
      outbox: null,
    });
  });

  it('marks a transient error as QUEUED and commits a retry event', async () => {
    const job = queuedJob();
    const { useCase, repository, engine } = createContext(job);
    engine.recognize.mockRejectedValue(
      new OcrEngineFailure(OcrErrorCode.OcrTimeout, 'timeout', true),
    );

    const result = await useCase.execute(command());

    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Queued,
      outcome: 'retry',
      resultRef: null,
      errorCode: OcrErrorCode.OcrTimeout,
    });
    expect(job.status).toBe(JobStatus.Queued);
    expect(job.attempts).toBe(1);
    expect(job.errorCode).toBeNull();
    expect(repository.commitProcessed).toHaveBeenCalledWith({
      job,
      messageId: 'message-1',
      outbox: {
        eventType: 'JobQueued',
        payload: {
          job_id: 'job-1',
          artifact_ref: 'documents/sample.pdf',
          options: { language: 'spa' },
          external_reference: 'external-1',
          correlation_id: 'correlation-1',
        },
      },
    });
  });

  it('dead-letters a transient error when attempts are exhausted', async () => {
    const job = queuedJob({ maxAttempts: 1 });
    const { useCase, repository, engine } = createContext(job);
    engine.recognize.mockRejectedValue(
      new OcrEngineFailure(OcrErrorCode.OcrTimeout, 'timeout', true),
    );

    const result = await useCase.execute(command());

    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.DeadLettered,
      outcome: 'dead_lettered',
      resultRef: null,
      errorCode: OcrErrorCode.OcrTimeout,
    });
    expect(job.errorCode).toBe(OcrErrorCode.OcrTimeout);
    expect(repository.commitProcessed).toHaveBeenCalledWith({
      job,
      messageId: 'message-1',
      outbox: null,
    });
  });

  it('treats unexpected errors as transient INTERNAL failures', async () => {
    const job = queuedJob();
    const { useCase, repository, storage } = createContext(job);
    storage.get.mockRejectedValue(new Error('storage unavailable'));

    const result = await useCase.execute(command());

    expect(result.outcome).toBe('retry');
    expect(job.status).toBe(JobStatus.Queued);
    expect(repository.commitProcessed).toHaveBeenCalledWith(
      expect.objectContaining({
        outbox: expect.objectContaining({ eventType: 'JobQueued' }),
      }),
    );
  });

  it('fails permanently when artifactRef is missing', async () => {
    const job = queuedJob({ artifactRef: null });
    const { useCase, repository, storage, engine } = createContext(job);

    const result = await useCase.execute(command());

    expect(result.outcome).toBe('failed');
    expect(job.status).toBe(JobStatus.Failed);
    expect(job.errorCode).toBe(OcrErrorCode.InvalidRequest);
    expect(storage.get).not.toHaveBeenCalled();
    expect(engine.recognize).not.toHaveBeenCalled();
    expect(repository.commitProcessed).toHaveBeenCalledWith({
      job,
      messageId: 'message-1',
      outbox: null,
    });
  });

  it('commits OcrCompleted for an already SUCCEEDED job', async () => {
    const job = succeededJob();
    const { useCase, repository, storage, engine } = createContext(job);

    const result = await useCase.execute(command());

    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Succeeded,
      outcome: 'already_succeeded',
      resultRef: 'existing-result',
    });
    expect(storage.get).not.toHaveBeenCalled();
    expect(engine.recognize).not.toHaveBeenCalled();
    expect(repository.commitProcessed).toHaveBeenCalledWith({
      job,
      messageId: 'message-1',
      outbox: {
        eventType: 'OcrCompleted',
        payload: expect.objectContaining({
          job_id: 'job-1',
          artifact_ref: 'documents/sample.pdf',
          result_ref: 'existing-result',
          text: 'existing text',
          page_count: 1,
        }),
      },
    });
  });

  it('returns duplicate without running the engine when the message was processed', async () => {
    const job = succeededJob();
    const { useCase, repository, storage, engine } = createContext(job);
    repository.isProcessed.mockResolvedValue(true);

    const result = await useCase.execute(command());

    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Succeeded,
      outcome: 'duplicate',
      resultRef: 'existing-result',
    });
    expect(storage.get).not.toHaveBeenCalled();
    expect(engine.recognize).not.toHaveBeenCalled();
    expect(repository.commitProcessed).not.toHaveBeenCalled();
  });

  it('returns duplicate when the final inbox insert loses the race', async () => {
    const job = queuedJob();
    const { useCase, repository, engine } = createContext(job);
    repository.commitProcessed.mockResolvedValue('duplicate');

    const result = await useCase.execute(command());

    expect(result.outcome).toBe('duplicate');
    expect(result.status).toBe(JobStatus.Succeeded);
    expect(engine.recognize).toHaveBeenCalledTimes(1);
  });

  it('rejects jobs that are not QUEUED', async () => {
    const job = createJob();
    const { useCase, repository } = createContext(job);

    const error = await useCase
      .execute(command())
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(JobNotProcessableError);
    expect((error as JobNotProcessableError).status).toBe(JobStatus.Pending);
    expect(repository.commitProcessed).not.toHaveBeenCalled();
  });

  it('throws JobNotFoundError when the job does not exist', async () => {
    const { useCase } = createContext(null);

    const error = await useCase
      .execute(command({ jobId: 'missing-job' }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(JobNotFoundError);
    expect((error as JobNotFoundError).jobId).toBe('missing-job');
  });

  it.each(['', '   '])('rejects an empty jobId %p', async (jobId) => {
    const { useCase } = createContext(null);

    await expect(useCase.execute(command({ jobId }))).rejects.toThrow(Error);
  });

  it.each(['', '   '])('rejects an empty messageId %p', async (messageId) => {
    const { useCase } = createContext(null);

    await expect(useCase.execute(command({ messageId }))).rejects.toThrow(
      Error,
    );
  });

  it.each([0, -1, 1.5, Number.NaN])(
    'rejects invalid attempt %p',
    async (attempt) => {
      const { useCase } = createContext(null);

      await expect(
        useCase.execute(command({ attempt })),
      ).rejects.toThrow(Error);
    },
  );
});
