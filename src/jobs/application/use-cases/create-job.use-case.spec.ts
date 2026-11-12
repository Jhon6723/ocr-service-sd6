import { JobStatus } from '../../domain/enums/job-status.enum';
import type { OcrJob } from '../../domain/entities/ocr-job';
import type { JobPublisher } from '../../domain/ports/job-publisher.port';
import type { JobRepository } from '../../domain/ports/job-repository.port';
import { CreateJobUseCase } from './create-job.use-case';

interface TestContext {
  useCase: CreateJobUseCase;
  save: jest.Mock;
  savedJobs: OcrJob[];
  publisher: jest.Mocked<JobPublisher>;
  generateId: jest.Mock;
}

function createContext(ids: string[] = ['job-1']): TestContext {
  const savedJobs: OcrJob[] = [];
  const save = jest.fn(async (job: OcrJob) => {
    savedJobs.push(job);
  });
  const repository: JobRepository = {
    findById: jest.fn(),
    save,
  };
  const publisher: jest.Mocked<JobPublisher> = {
    publishJobQueued: jest.fn().mockResolvedValue(undefined),
    publishJobRetry: jest.fn().mockResolvedValue(undefined),
    publishOcrCompleted: jest.fn().mockResolvedValue(undefined),
  };
  const generateId = jest.fn();
  ids.forEach((id) => generateId.mockReturnValueOnce(id));

  return {
    useCase: new CreateJobUseCase(repository, publisher, generateId),
    save,
    savedJobs,
    publisher,
    generateId,
  };
}

describe('CreateJobUseCase', () => {
  it('creates a QUEUED job, saves it and publishes JobQueued', async () => {
    const { useCase, savedJobs, publisher } = createContext(['job-1']);

    const result = await useCase.execute({
      artifactRef: ' documents/sample.pdf ',
      options: { language: 'spa' },
      externalReference: 'external-1',
      correlationId: 'correlation-1',
    });

    expect(result).toEqual({
      jobId: 'job-1',
      status: JobStatus.Queued,
    });
    expect(savedJobs).toHaveLength(1);
    expect(savedJobs[0].status).toBe(JobStatus.Queued);
    expect(savedJobs[0].artifactRef).toBe('documents/sample.pdf');
    expect(publisher.publishJobQueued).toHaveBeenCalledWith(
      {
        job_id: 'job-1',
        artifact_ref: 'documents/sample.pdf',
        options: { language: 'spa' },
        external_reference: 'external-1',
        correlation_id: 'correlation-1',
      },
      1,
    );
  });

  it('generates a correlation id when none is provided', async () => {
    const { useCase, publisher, generateId } = createContext([
      'job-1',
      'correlation-1',
    ]);

    await useCase.execute({
      artifactRef: 'documents/sample.pdf',
      externalReference: null,
    });

    expect(generateId).toHaveBeenCalledTimes(2);
    expect(publisher.publishJobQueued).toHaveBeenCalledWith(
      expect.objectContaining({
        job_id: 'job-1',
        correlation_id: 'correlation-1',
        external_reference: '',
      }),
      1,
    );
  });

  it('uses an empty external_reference in the message when the job has null', async () => {
    const { useCase, publisher } = createContext(['job-1']);

    await useCase.execute({
      artifactRef: 'documents/sample.pdf',
      externalReference: null,
      correlationId: 'correlation-1',
    });

    expect(publisher.publishJobQueued).toHaveBeenCalledWith(
      expect.objectContaining({
        external_reference: '',
        correlation_id: 'correlation-1',
      }),
      1,
    );
  });

  it('defaults options to an empty object', async () => {
    const { useCase, publisher } = createContext(['job-1']);

    await useCase.execute({
      artifactRef: 'documents/sample.pdf',
      externalReference: null,
      correlationId: 'correlation-1',
    });

    expect(publisher.publishJobQueued).toHaveBeenCalledWith(
      expect.objectContaining({ options: {} }),
      1,
    );
  });

  it.each([
    { artifactRef: '', externalReference: null },
    { artifactRef: '   ', externalReference: null },
  ])('rejects invalid artifactRef %p', async (command) => {
    const { useCase, save } = createContext();

    await expect(useCase.execute(command)).rejects.toThrow(Error);
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['', '   '])(
    'rejects an empty correlationId %p',
    async (correlationId) => {
      const { useCase, save } = createContext();

      await expect(
        useCase.execute({
          artifactRef: 'documents/sample.pdf',
          externalReference: null,
          correlationId,
        }),
      ).rejects.toThrow(Error);
      expect(save).not.toHaveBeenCalled();
    },
  );

  it('rejects an empty externalReference when it is not null', async () => {
    const { useCase, save } = createContext();

    await expect(
      useCase.execute({
        artifactRef: 'documents/sample.pdf',
        externalReference: '   ',
      }),
    ).rejects.toThrow(Error);
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects non-object options', async () => {
    const { useCase, save } = createContext();

    await expect(
      useCase.execute({
        artifactRef: 'documents/sample.pdf',
        externalReference: null,
        options: [] as unknown as Readonly<Record<string, unknown>>,
      }),
    ).rejects.toThrow(Error);
    expect(save).not.toHaveBeenCalled();
  });

  it('propagates publisher errors after saving the queued job', async () => {
    const { useCase, savedJobs, publisher } = createContext(['job-1']);
    publisher.publishJobQueued.mockRejectedValue(new Error('broker down'));

    await expect(
      useCase.execute({
        artifactRef: 'documents/sample.pdf',
        externalReference: null,
        correlationId: 'correlation-1',
      }),
    ).rejects.toThrow('broker down');

    expect(savedJobs).toHaveLength(1);
    expect(savedJobs[0].status).toBe(JobStatus.Queued);
  });
});
