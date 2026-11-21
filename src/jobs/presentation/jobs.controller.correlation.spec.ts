import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { CreateJobUseCase } from '../application/use-cases/create-job.use-case';
import type { GetJobResultUseCase } from '../application/use-cases/get-job-result.use-case';
import type { GetJobStatusUseCase } from '../application/use-cases/get-job-status.use-case';
import { JobStatus } from '../domain/enums/job-status.enum';
import { getLogContext, runWithLogContext } from '../../shared/logging/log-context';
import { JobsController } from './jobs.controller';

function createController(): {
  controller: JobsController;
  create: jest.Mock;
  status: jest.Mock;
  result: jest.Mock;
} {
  const create = jest.fn().mockResolvedValue({
    jobId: 'job-1',
    status: JobStatus.Queued,
  });
  const status = jest.fn();
  const result = jest.fn();
  const controller = new JobsController(
    { execute: create } as unknown as CreateJobUseCase,
    { execute: status } as unknown as GetJobStatusUseCase,
    { execute: result } as unknown as GetJobResultUseCase,
  );

  return { controller, create, status, result };
}

const body = {
  artifact_ref: 'documents/sample.pdf',
  external_reference: null,
};

describe('JobsController correlation propagation', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uses the request context correlation id when the body omits it', async () => {
    const { controller, create } = createController();

    await runWithLogContext({ correlationId: 'header-1' }, async () => {
      const response = await controller.create(body);

      expect(create).toHaveBeenCalledWith({
        artifactRef: 'documents/sample.pdf',
        options: {},
        metadata: null,
        externalReference: null,
        correlationId: 'header-1',
      });
      expect(getLogContext()).toEqual({
        correlationId: 'header-1',
        jobId: 'job-1',
      });
      expect(response).toEqual({ job_id: 'job-1', status: 'QUEUED' });
    });
  });

  it('prefers correlation_id from the body over the header context', async () => {
    const { controller, create } = createController();

    await runWithLogContext({ correlationId: 'header-1' }, async () => {
      await controller.create({ ...body, correlation_id: 'body-1' });

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ correlationId: 'body-1' }),
      );
      expect(getLogContext()?.correlationId).toBe('body-1');
      expect(getLogContext()?.jobId).toBe('job-1');
    });
  });

  it('generates a correlation id when neither the body nor the context has one', async () => {
    const { controller, create } = createController();

    await runWithLogContext({}, async () => {
      await controller.create(body);

      const command = create.mock.calls[0][0] as { correlationId: string };

      expect(command.correlationId).toEqual(expect.any(String));
      expect(command.correlationId.length).toBeGreaterThan(0);
      expect(getLogContext()?.correlationId).toBe(command.correlationId);
    });
  });

  it('adds the job id to the context for status requests', async () => {
    const { controller, status } = createController();
    const jobId = randomUUID();
    status.mockResolvedValue({
      jobId,
      status: JobStatus.Queued,
      attempts: 0,
      errorCode: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await runWithLogContext({ correlationId: 'header-1' }, async () => {
      await controller.status(jobId);

      expect(getLogContext()).toEqual({
        correlationId: 'header-1',
        jobId,
      });
    });
  });
});
