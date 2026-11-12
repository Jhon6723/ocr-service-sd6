import { CreateOcrJobInput, OcrJob } from './ocr-job';
import { JobStatus } from '../enums/job-status.enum';
import { OcrErrorCode } from '../enums/ocr-error-code.enum';
import { InvalidJobTransitionError } from '../errors/invalid-job-transition.error';

const BASE_TIME = new Date('2026-11-11T00:00:00.000Z');

function createJob(overrides: Partial<CreateOcrJobInput> = {}): OcrJob {
  return OcrJob.create({
    id: overrides.id ?? 'job-1',
    artifactRef: overrides.artifactRef,
    options: overrides.options,
    externalReference: overrides.externalReference ?? null,
    correlationId: overrides.correlationId ?? 'correlation-1',
    maxAttempts: overrides.maxAttempts,
    createdAt: overrides.createdAt,
  });
}

function queuedJob(overrides: Partial<CreateOcrJobInput> = {}): OcrJob {
  const job = createJob(overrides);
  job.markQueued();
  return job;
}

function processingJob(overrides: Partial<CreateOcrJobInput> = {}): OcrJob {
  const job = queuedJob(overrides);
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
  job.markFailedPermanently(OcrErrorCode.Internal, 'permanent error');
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

function snapshot(job: OcrJob): Record<string, unknown> {
  return {
    status: job.status,
    attempts: job.attempts,
    artifactRef: job.artifactRef,
    result: job.result,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    externalReference: job.externalReference,
    correlationId: job.correlationId,
    updatedAt: job.updatedAt,
  };
}

function captureError(action: () => void): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }

  return undefined;
}

interface TransitionCase {
  method: string;
  invoke: (job: OcrJob) => void;
  validFrom: JobStatus;
  targetStatus: JobStatus;
}

const transitionCases: TransitionCase[] = [
  {
    method: 'markQueued',
    invoke: (job) => job.markQueued(),
    validFrom: JobStatus.Pending,
    targetStatus: JobStatus.Queued,
  },
  {
    method: 'markProcessing',
    invoke: (job) => job.markProcessing(),
    validFrom: JobStatus.Queued,
    targetStatus: JobStatus.Processing,
  },
  {
    method: 'markSucceeded',
    invoke: (job) =>
      job.markSucceeded({
        resultRef: 'result-1',
        text: 'recognized text',
        pageCount: 1,
        warnings: [],
      }),
    validFrom: JobStatus.Processing,
    targetStatus: JobStatus.Succeeded,
  },
  {
    method: 'markFailedPermanently',
    invoke: (job) =>
      job.markFailedPermanently(OcrErrorCode.Internal, 'permanent error'),
    validFrom: JobStatus.Processing,
    targetStatus: JobStatus.Failed,
  },
  {
    method: 'markTransientFailure',
    invoke: (job) =>
      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'transient error'),
    validFrom: JobStatus.Processing,
    targetStatus: JobStatus.Queued,
  },
  {
    method: 'markDeadLetteredFromQueue',
    invoke: (job) =>
      job.markDeadLetteredFromQueue(OcrErrorCode.Internal, 'poison message'),
    validFrom: JobStatus.Queued,
    targetStatus: JobStatus.DeadLettered,
  },
];

const statuses = Object.values(JobStatus) as JobStatus[];
const transitionMatrix = transitionCases.flatMap((transition) =>
  statuses.map((status) => ({ ...transition, status })),
);

describe('OcrJob', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(BASE_TIME);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('creation', () => {
    it('initializes a job in PENDING with zero attempts and no artifacts', () => {
      const job = createJob();

      expect(job.id).toBe('job-1');
      expect(job.status).toBe(JobStatus.Pending);
      expect(job.attempts).toBe(0);
      expect(job.artifactRef).toBeNull();
      expect(job.resultRef).toBeNull();
      expect(job.result).toBeNull();
      expect(job.errorCode).toBeNull();
      expect(job.errorMessage).toBeNull();
      expect(job.externalReference).toBeNull();
      expect(job.correlationId).toBe('correlation-1');
      expect(job.maxAttempts).toBe(3);
      expect(job.options).toEqual({});
      expect(job.createdAt).toBeInstanceOf(Date);
      expect(job.updatedAt).toBe(job.createdAt);
    });

    it('preserves supplied creation data', () => {
      const createdAt = new Date('2026-10-01T00:00:00.000Z');
      const job = createJob({
        artifactRef: 'artifact-1',
        options: { language: 'spa' },
        externalReference: 'external-1',
        correlationId: 'correlation-1',
        maxAttempts: 5,
        createdAt,
      });

      expect(job.artifactRef).toBe('artifact-1');
      expect(job.options).toEqual({ language: 'spa' });
      expect(job.externalReference).toBe('external-1');
      expect(job.correlationId).toBe('correlation-1');
      expect(job.maxAttempts).toBe(5);
      expect(job.createdAt).toBe(createdAt);
      expect(job.updatedAt).toBe(createdAt);
      expect(job.status).toBe(JobStatus.Pending);
    });

    it('rejects an empty id', () => {
      expect(() =>
        OcrJob.create({
          id: '   ',
          externalReference: null,
          correlationId: 'correlation-1',
        }),
      ).toThrow(Error);
    });

    it('rejects an empty correlationId', () => {
      expect(() => createJob({ correlationId: '   ' })).toThrow(Error);
    });

    it('rejects an empty externalReference when it is not null', () => {
      expect(() => createJob({ externalReference: '   ' })).toThrow(Error);
    });

    it.each([0, -1, 1.5, Number.NaN])(
      'rejects invalid maxAttempts %p',
      (maxAttempts) => {
        expect(() => createJob({ maxAttempts })).toThrow(Error);
      },
    );

    it('prevents constructing arbitrary states through the public API', () => {
      const typeOnly = (): void => {
        // @ts-expect-error -- the constructor is private
        void new OcrJob({ id: 'job-1' });
        // @ts-expect-error -- status is not accepted by create()
        void OcrJob.create({ id: 'job-1', status: JobStatus.Queued });
      };

      expect(typeOnly).toBeDefined();
    });
  });

  describe('approved transitions', () => {
    it('moves PENDING to QUEUED without changing attempts', () => {
      const job = createJob();

      job.markQueued();

      expect(job.status).toBe(JobStatus.Queued);
      expect(job.attempts).toBe(0);
      expect(job.errorCode).toBeNull();
      expect(job.errorMessage).toBeNull();
    });

    it('increments attempts when moving QUEUED to PROCESSING', () => {
      const job = queuedJob();

      job.markProcessing();

      expect(job.status).toBe(JobStatus.Processing);
      expect(job.attempts).toBe(1);
      expect(job.errorCode).toBeNull();
      expect(job.errorMessage).toBeNull();
    });

    it('moves PROCESSING to SUCCEEDED and stores the result', () => {
      const job = processingJob();

      job.markSucceeded({
        resultRef: 'result-1',
        text: 'recognized text',
        pageCount: 2,
        warnings: ['low confidence'],
      });

      expect(job.status).toBe(JobStatus.Succeeded);
      expect(job.resultRef).toBe('result-1');
      expect(job.result).toEqual({
        resultRef: 'result-1',
        text: 'recognized text',
        pageCount: 2,
        warnings: ['low confidence'],
      });
      expect(job.errorCode).toBeNull();
      expect(job.errorMessage).toBeNull();
    });

    it('moves PROCESSING to FAILED with a permanent error', () => {
      const job = processingJob();

      job.markFailedPermanently(OcrErrorCode.EncryptedPdf, 'encrypted pdf');

      expect(job.status).toBe(JobStatus.Failed);
      expect(job.resultRef).toBeNull();
      expect(job.errorCode).toBe(OcrErrorCode.EncryptedPdf);
      expect(job.errorMessage).toBe('encrypted pdf');
    });

    it('requeues PROCESSING on a transient failure while attempts remain', () => {
      const job = processingJob({ maxAttempts: 2 });

      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'timeout');

      expect(job.status).toBe(JobStatus.Queued);
      expect(job.attempts).toBe(1);
      expect(job.errorCode).toBeNull();
      expect(job.errorMessage).toBeNull();
    });

    it('dead-letters PROCESSING when attempts are exhausted', () => {
      const job = processingJob({ maxAttempts: 2 });
      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'first timeout');
      job.markProcessing();

      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'second timeout');

      expect(job.status).toBe(JobStatus.DeadLettered);
      expect(job.attempts).toBe(2);
      expect(job.errorCode).toBe(OcrErrorCode.OcrTimeout);
      expect(job.errorMessage).toBe('second timeout');
    });

    it('dead-letters a QUEUED job as a poison message without processing attempts', () => {
      const job = queuedJob();

      job.markDeadLetteredFromQueue(OcrErrorCode.Internal, 'poison message');

      expect(job.status).toBe(JobStatus.DeadLettered);
      expect(job.attempts).toBe(0);
      expect(job.errorCode).toBe(OcrErrorCode.Internal);
      expect(job.errorMessage).toBe('poison message');
    });

    it('uses the default limit of three processing attempts', () => {
      const job = processingJob();
      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'first timeout');
      job.markProcessing();
      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'second timeout');
      job.markProcessing();

      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'third timeout');

      expect(job.status).toBe(JobStatus.DeadLettered);
      expect(job.attempts).toBe(3);
    });

    it('uses a single attempt as the minimum exhaustion boundary', () => {
      const job = processingJob({ maxAttempts: 1 });

      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'timeout');

      expect(job.status).toBe(JobStatus.DeadLettered);
      expect(job.attempts).toBe(1);
    });

    it('updates updatedAt on every transition', () => {
      const job = createJob();
      expect(job.updatedAt).toEqual(job.createdAt);

      jest.advanceTimersByTime(1000);
      job.markQueued();
      expect(job.updatedAt.getTime()).toBe(job.createdAt.getTime() + 1000);

      jest.advanceTimersByTime(1000);
      job.markProcessing();
      expect(job.updatedAt.getTime()).toBe(job.createdAt.getTime() + 2000);
    });

    it('keeps artifact and options across transitions', () => {
      const job = processingJob({
        artifactRef: 'artifact-1',
        options: { language: 'spa' },
        maxAttempts: 2,
      });

      job.markTransientFailure(OcrErrorCode.OcrTimeout, 'timeout');

      expect(job.artifactRef).toBe('artifact-1');
      expect(job.options).toEqual({ language: 'spa' });
      expect(job.id).toBe('job-1');
    });
  });

  describe('transition matrix', () => {
    it.each(transitionMatrix)(
      '$method from $status',
      ({ method, invoke, validFrom, targetStatus, status }) => {
        const job = jobInStatus(status);

        if (status === validFrom) {
          invoke(job);
          expect(job.status).toBe(targetStatus);
          return;
        }

        const before = snapshot(job);
        const error = captureError(() => invoke(job));

        expect(error).toBeInstanceOf(InvalidJobTransitionError);

        const transitionError = error as InvalidJobTransitionError;
        expect(transitionError.currentStatus).toBe(status);
        expect(transitionError.targetStatus).toBe(targetStatus);
        expect(transitionError.method).toBe(method);
        expect(snapshot(job)).toEqual(before);
      },
    );
  });

  describe('argument validation', () => {
    it.each(['', '   '])(
      'rejects an empty resultRef %p and keeps PROCESSING',
      (resultRef) => {
        const job = processingJob();

        expect(() =>
          job.markSucceeded({
            resultRef,
            text: 'recognized text',
            pageCount: 1,
            warnings: [],
          }),
        ).toThrow(Error);
        expect(job.status).toBe(JobStatus.Processing);
        expect(job.resultRef).toBeNull();
      },
    );

    it.each([-1, 1.5, Number.NaN])(
      'rejects invalid pageCount %p and keeps PROCESSING',
      (pageCount) => {
        const job = processingJob();

        expect(() =>
          job.markSucceeded({
            resultRef: 'result-1',
            text: 'recognized text',
            pageCount,
            warnings: [],
          }),
        ).toThrow(Error);
        expect(job.status).toBe(JobStatus.Processing);
        expect(job.resultRef).toBeNull();
      },
    );

    it('stores a null error message when none is provided', () => {
      const job = processingJob();

      job.markFailedPermanently(OcrErrorCode.Internal);

      expect(job.errorCode).toBe(OcrErrorCode.Internal);
      expect(job.errorMessage).toBeNull();
    });
  });
});
