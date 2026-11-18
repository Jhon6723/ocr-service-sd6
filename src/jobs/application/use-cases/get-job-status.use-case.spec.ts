import { OcrJob } from '../../domain/entities/ocr-job';
import { JobStatus } from '../../domain/enums/job-status.enum';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import type { JobRepository } from '../../domain/ports/job-repository.port';
import { JobNotFoundError } from '../errors/job-not-found.error';
import { GetJobStatusUseCase } from './get-job-status.use-case';

const CREATED_AT = new Date('2026-11-11T00:00:00.000Z');

function createJob(): OcrJob {
  return OcrJob.create({
    id: 'job-1',
    artifactRef: 'artifact-1',
    externalReference: null,
    correlationId: 'correlation-1',
    createdAt: CREATED_AT,
  });
}

function queuedJob(): OcrJob {
  const job = createJob();
  job.markQueued();
  return job;
}

function processingJob(): OcrJob {
  const job = queuedJob();
  job.markProcessing();
  return job;
}

function succeededJob(): OcrJob {
  const job = processingJob();
  job.markSucceeded({
    resultRef: 'result-1',
    text: 'recognized text',
    pageCount: 1,
    warnings: [],
  });
  return job;
}

function failedJob(): OcrJob {
  const job = processingJob();
  job.markFailedPermanently(OcrErrorCode.EncryptedPdf, 'encrypted pdf');
  return job;
}

function deadLetteredJob(): OcrJob {
  const job = queuedJob();
  job.markDeadLetteredFromQueue(OcrErrorCode.Internal, 'poison message');
  return job;
}

function jobInStatus(status: JobStatus): OcrJob {
  switch (status) {
    case JobStatus.Pending:
      return createJob();
    case JobStatus.Queued:
      return queuedJob();
    case JobStatus.Processing:
      return processingJob();
    case JobStatus.Succeeded:
      return succeededJob();
    case JobStatus.Failed:
      return failedJob();
    case JobStatus.DeadLettered:
      return deadLetteredJob();
  }

  throw new Error(`Unsupported status: ${status}`);
}

function repositoryFor(job: OcrJob | null): {
  repository: JobRepository;
  findById: jest.Mock;
  save: jest.Mock;
} {
  const findById = jest.fn().mockResolvedValue(job);
  const save = jest.fn().mockResolvedValue(undefined);

  return {
    repository: {
      findById,
      save,
      createWithOutbox: jest.fn(),
      isProcessed: jest.fn(),
      commitProcessed: jest.fn(),
    },
    findById,
    save,
  };
}

describe('GetJobStatusUseCase', () => {
  it('returns the status data for an existing job', async () => {
    const job = processingJob();
    const { repository, findById } = repositoryFor(job);

    const result = await new GetJobStatusUseCase(repository).execute({
      jobId: 'job-1',
    });

    expect(findById).toHaveBeenCalledWith('job-1');
    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Processing,
      attempts: 1,
      errorCode: null,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    });
  });

  it('throws JobNotFoundError when the job does not exist', async () => {
    const { repository } = repositoryFor(null);

    const error = await new GetJobStatusUseCase(repository)
      .execute({ jobId: 'missing-job' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(JobNotFoundError);
    expect((error as JobNotFoundError).jobId).toBe('missing-job');
  });

  it.each(['', '   '])(
    'rejects an empty jobId %p without querying the repository',
    async (jobId) => {
      const { repository, findById } = repositoryFor(null);

      await expect(
        new GetJobStatusUseCase(repository).execute({ jobId }),
      ).rejects.toThrow(Error);
      expect(findById).not.toHaveBeenCalled();
    },
  );

  it.each(Object.values(JobStatus) as JobStatus[])(
    'preserves the %s status and its metadata',
    async (status) => {
      const job = jobInStatus(status);
      const { repository } = repositoryFor(job);

      const result = await new GetJobStatusUseCase(repository).execute({
        jobId: job.id,
      });

      expect(result.status).toBe(status);
      expect(result.attempts).toBe(job.attempts);
      expect(result.errorCode).toBe(job.errorCode);
      expect(result.createdAt).toBe(job.createdAt);
      expect(result.updatedAt).toBe(job.updatedAt);
    },
  );

  it('does not expose artifactRef, resultRef or errorMessage', async () => {
    const succeeded = succeededJob();
    const succeededResult = await new GetJobStatusUseCase(
      repositoryFor(succeeded).repository,
    ).execute({ jobId: succeeded.id });

    expect(Object.keys(succeededResult).sort()).toEqual([
      'attempts',
      'createdAt',
      'errorCode',
      'jobId',
      'status',
      'updatedAt',
    ]);
    expect(succeededResult).not.toHaveProperty('artifactRef');
    expect(succeededResult).not.toHaveProperty('resultRef');
    expect(succeededResult).not.toHaveProperty('errorMessage');

    const failed = failedJob();
    const failedResult = await new GetJobStatusUseCase(
      repositoryFor(failed).repository,
    ).execute({ jobId: failed.id });

    expect(failedResult).not.toHaveProperty('artifactRef');
    expect(failedResult).not.toHaveProperty('resultRef');
    expect(failedResult).not.toHaveProperty('errorMessage');
  });

  it('does not call save', async () => {
    const job = createJob();
    const { repository, save } = repositoryFor(job);

    await new GetJobStatusUseCase(repository).execute({ jobId: job.id });

    expect(save).not.toHaveBeenCalled();
  });

  it('does not modify the aggregate', async () => {
    const job = processingJob();
    const before = {
      status: job.status,
      attempts: job.attempts,
      artifactRef: job.artifactRef,
      resultRef: job.resultRef,
      errorCode: job.errorCode,
      errorMessage: job.errorMessage,
      updatedAt: job.updatedAt,
    };

    await new GetJobStatusUseCase(repositoryFor(job).repository).execute({
      jobId: job.id,
    });

    expect({
      status: job.status,
      attempts: job.attempts,
      artifactRef: job.artifactRef,
      resultRef: job.resultRef,
      errorCode: job.errorCode,
      errorMessage: job.errorMessage,
      updatedAt: job.updatedAt,
    }).toEqual(before);
  });

  it('propagates repository errors', async () => {
    const error = new Error('repository unavailable');
    const repository: JobRepository = {
      findById: jest.fn().mockRejectedValue(error),
      save: jest.fn(),
      createWithOutbox: jest.fn(),
      isProcessed: jest.fn(),
      commitProcessed: jest.fn(),
    };

    await expect(
      new GetJobStatusUseCase(repository).execute({ jobId: 'job-1' }),
    ).rejects.toBe(error);
  });
});
