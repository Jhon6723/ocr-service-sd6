import { OcrJob } from '../../domain/entities/ocr-job';
import { JobStatus } from '../../domain/enums/job-status.enum';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import type { JobRepository } from '../../domain/ports/job-repository.port';
import { JobNotFoundError } from '../errors/job-not-found.error';
import { JobResultNotReadyError } from '../errors/job-result-not-ready.error';
import { GetJobResultUseCase } from './get-job-result.use-case';

function createJob(overrides: Partial<Parameters<typeof OcrJob.create>[0]> = {}): OcrJob {
  return OcrJob.create({
    id: overrides.id ?? 'job-1',
    artifactRef: overrides.artifactRef ?? 'artifact-1',
    options: overrides.options,
    externalReference: overrides.externalReference ?? null,
    correlationId: overrides.correlationId ?? 'correlation-1',
    maxAttempts: overrides.maxAttempts,
    createdAt: overrides.createdAt,
  });
}

function jobInStatus(status: JobStatus): OcrJob {
  const job = createJob();
  job.markQueued();

  if (status === JobStatus.Pending) {
    return createJob();
  }

  if (status === JobStatus.Queued) {
    return job;
  }

  if (status === JobStatus.Processing) {
    job.markProcessing();
    return job;
  }

  if (status === JobStatus.Succeeded) {
    job.markProcessing();
    job.markSucceeded({
      resultRef: 'result-1',
      text: 'recognized text',
      pageCount: 2,
      warnings: ['low confidence'],
    });
    return job;
  }

  if (status === JobStatus.Failed) {
    job.markProcessing();
    job.markFailedPermanently(OcrErrorCode.EncryptedPdf, 'encrypted pdf');
    return job;
  }

  job.markDeadLetteredFromQueue(OcrErrorCode.Internal, 'poison message');
  return job;
}

function repositoryFor(job: OcrJob | null): {
  repository: JobRepository;
  findById: jest.Mock;
} {
  const findById = jest.fn().mockResolvedValue(job);

  return {
    repository: {
      findById,
      save: jest.fn(),
      createWithOutbox: jest.fn(),
      isProcessed: jest.fn(),
      commitProcessed: jest.fn(),
    },
    findById,
  };
}

describe('GetJobResultUseCase', () => {
  it('returns the result of a SUCCEEDED job', async () => {
    const job = jobInStatus(JobStatus.Succeeded);
    const { repository, findById } = repositoryFor(job);

    const result = await new GetJobResultUseCase(repository).execute({
      jobId: ' job-1 ',
    });

    expect(findById).toHaveBeenCalledWith('job-1');
    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Succeeded,
      resultRef: 'result-1',
      text: 'recognized text',
      pageCount: 2,
      warnings: ['low confidence'],
    });
  });

  it('throws JobNotFoundError when the job does not exist', async () => {
    const { repository } = repositoryFor(null);

    const error = await new GetJobResultUseCase(repository)
      .execute({ jobId: 'missing-job' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(JobNotFoundError);
    expect((error as JobNotFoundError).jobId).toBe('missing-job');
  });

  it.each([
    JobStatus.Pending,
    JobStatus.Queued,
    JobStatus.Processing,
    JobStatus.Failed,
    JobStatus.DeadLettered,
  ])('throws JobResultNotReadyError for %s', async (status) => {
    const job = jobInStatus(status);
    const { repository } = repositoryFor(job);

    const error = await new GetJobResultUseCase(repository)
      .execute({ jobId: job.id })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(JobResultNotReadyError);
    expect((error as JobResultNotReadyError).jobId).toBe(job.id);
    expect((error as JobResultNotReadyError).status).toBe(status);
  });

  it.each(['', '   '])(
    'rejects an empty jobId %p without querying the repository',
    async (jobId) => {
      const { repository, findById } = repositoryFor(null);

      await expect(
        new GetJobResultUseCase(repository).execute({ jobId }),
      ).rejects.toThrow(Error);
      expect(findById).not.toHaveBeenCalled();
    },
  );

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
      new GetJobResultUseCase(repository).execute({ jobId: 'job-1' }),
    ).rejects.toBe(error);
  });
});
