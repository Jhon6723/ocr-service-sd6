import { JobStatus } from '../../domain/enums/job-status.enum';
import type { OcrJob } from '../../domain/entities/ocr-job';
import type {
  JobRepository,
  OutboxEvent,
} from '../../domain/ports/job-repository.port';
import { CreateJobUseCase } from './create-job.use-case';

interface TestContext {
  useCase: CreateJobUseCase;
  createWithOutbox: jest.Mock;
  storedJobs: OcrJob[];
  outboxEvents: OutboxEvent[];
  generateId: jest.Mock;
}

function createContext(ids: string[] = ['job-1']): TestContext {
  const storedJobs: OcrJob[] = [];
  const outboxEvents: OutboxEvent[] = [];
  const createWithOutbox = jest.fn(
    async (job: OcrJob, outbox: OutboxEvent) => {
      storedJobs.push(job);
      outboxEvents.push(outbox);
    },
  );
  const repository: JobRepository = {
    findById: jest.fn(),
    save: jest.fn(),
    createWithOutbox,
    isProcessed: jest.fn(),
    commitProcessed: jest.fn(),
  };
  const generateId = jest.fn();
  ids.forEach((id) => generateId.mockReturnValueOnce(id));

  return {
    useCase: new CreateJobUseCase(repository, generateId),
    createWithOutbox,
    storedJobs,
    outboxEvents,
    generateId,
  };
}

describe('CreateJobUseCase', () => {
  it('creates a QUEUED job and writes JobQueued to the outbox', async () => {
    const { useCase, storedJobs, createWithOutbox } = createContext([
      'job-1',
    ]);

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
    expect(storedJobs).toHaveLength(1);
    expect(storedJobs[0].status).toBe(JobStatus.Queued);
    expect(storedJobs[0].artifactRef).toBe('documents/sample.pdf');
    expect(createWithOutbox).toHaveBeenCalledWith(storedJobs[0], {
      eventType: 'JobQueued',
      payload: {
        job_id: 'job-1',
        artifact_ref: 'documents/sample.pdf',
        options: { language: 'spa' },
        external_reference: 'external-1',
        correlation_id: 'correlation-1',
      },
    });
  });

  it('generates a correlation id when none is provided', async () => {
    const { useCase, outboxEvents, generateId } = createContext([
      'job-1',
      'correlation-1',
    ]);

    await useCase.execute({
      artifactRef: 'documents/sample.pdf',
      externalReference: null,
    });

    expect(generateId).toHaveBeenCalledTimes(2);
    expect(outboxEvents[0]).toEqual({
      eventType: 'JobQueued',
      payload: expect.objectContaining({
        job_id: 'job-1',
        correlation_id: 'correlation-1',
        external_reference: '',
      }),
    });
  });

  it('uses an empty external_reference in the message when the job has null', async () => {
    const { useCase, outboxEvents } = createContext(['job-1']);

    await useCase.execute({
      artifactRef: 'documents/sample.pdf',
      externalReference: null,
      correlationId: 'correlation-1',
    });

    expect(outboxEvents[0]).toEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          external_reference: '',
          correlation_id: 'correlation-1',
        }),
      }),
    );
  });

  it('defaults options to an empty object', async () => {
    const { useCase, outboxEvents } = createContext(['job-1']);

    await useCase.execute({
      artifactRef: 'documents/sample.pdf',
      externalReference: null,
      correlationId: 'correlation-1',
    });

    expect(outboxEvents[0]).toEqual(
      expect.objectContaining({
        payload: expect.objectContaining({ options: {} }),
      }),
    );
  });

  it.each([
    { artifactRef: '', externalReference: null },
    { artifactRef: '   ', externalReference: null },
  ])('rejects invalid artifactRef %p', async (command) => {
    const { useCase, createWithOutbox } = createContext();

    await expect(useCase.execute(command)).rejects.toThrow(Error);
    expect(createWithOutbox).not.toHaveBeenCalled();
  });

  it.each(['', '   '])(
    'rejects an empty correlationId %p',
    async (correlationId) => {
      const { useCase, createWithOutbox } = createContext();

      await expect(
        useCase.execute({
          artifactRef: 'documents/sample.pdf',
          externalReference: null,
          correlationId,
        }),
      ).rejects.toThrow(Error);
      expect(createWithOutbox).not.toHaveBeenCalled();
    },
  );

  it('rejects an empty externalReference when it is not null', async () => {
    const { useCase, createWithOutbox } = createContext();

    await expect(
      useCase.execute({
        artifactRef: 'documents/sample.pdf',
        externalReference: '   ',
      }),
    ).rejects.toThrow(Error);
    expect(createWithOutbox).not.toHaveBeenCalled();
  });

  it('rejects non-object options', async () => {
    const { useCase, createWithOutbox } = createContext();

    await expect(
      useCase.execute({
        artifactRef: 'documents/sample.pdf',
        externalReference: null,
        options: [] as unknown as Readonly<Record<string, unknown>>,
      }),
    ).rejects.toThrow(Error);
    expect(createWithOutbox).not.toHaveBeenCalled();
  });

  it('propagates outbox transaction errors', async () => {
    const { useCase, createWithOutbox } = createContext(['job-1']);
    createWithOutbox.mockRejectedValue(new Error('outbox down'));

    await expect(
      useCase.execute({
        artifactRef: 'documents/sample.pdf',
        externalReference: null,
        correlationId: 'correlation-1',
      }),
    ).rejects.toThrow('outbox down');

    expect(createWithOutbox).toHaveBeenCalledTimes(1);
  });
});
