import { DataSource } from 'typeorm';
import { CreateJobUseCase } from '../../src/jobs/application/use-cases/create-job.use-case';
import { ProcessJobUseCase } from '../../src/jobs/application/use-cases/process-job.use-case';
import { JobStatus } from '../../src/jobs/domain/enums/job-status.enum';
import type { OcrEngine } from '../../src/jobs/domain/ports/ocr-engine.port';
import { InMemoryArtifactStorage } from '../../src/jobs/infrastructure/in-memory/in-memory-artifact-storage';
import { PostgresJobRepository } from '../../src/jobs/infrastructure/persistence/postgres/postgres-job.repository';
import { buildDataSourceOptions } from '../../src/shared/config/database-options';

const integrationDatabaseUrl = process.env.DATABASE_URL ?? '';
const describeIntegration =
  integrationDatabaseUrl.length === 0 ? describe.skip : describe;

describeIntegration('PostgresJobRepository (integration)', () => {
  let dataSource: DataSource;
  let repository: PostgresJobRepository;

  beforeAll(async () => {
    dataSource = new DataSource(
      buildDataSourceOptions(integrationDatabaseUrl),
    );
    await dataSource.initialize();

    const [tables] = await dataSource.query(
      `SELECT
         to_regclass('public.ocr_job') AS ocr_job,
         to_regclass('public.outbox_message') AS outbox_message,
         to_regclass('public.processed_message') AS processed_message`,
    );

    if (
      tables.ocr_job === null ||
      tables.outbox_message === null ||
      tables.processed_message === null
    ) {
      throw new Error(
        'Integration tables are missing; run migration:run against DATABASE_URL first',
      );
    }

    repository = new PostgresJobRepository(dataSource);
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE "processed_message", "outbox_message", "ocr_job" CASCADE',
    );
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  it('creates ocr_job and outbox_message JobQueued together', async () => {
    const useCase = new CreateJobUseCase(repository);

    const result = await useCase.execute({
      artifactRef: 'documents/integration-create.pdf',
      options: { language: 'spa' },
      externalReference: 'external-integration',
      correlationId: 'correlation-integration',
    });

    expect(result.status).toBe(JobStatus.Queued);

    const jobs = await dataSource.query(
      `SELECT "id", "status", "artifact_ref", "attempts", "heartbeat_at"
       FROM "ocr_job" WHERE "id" = $1`,
      [result.jobId],
    );

    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe('QUEUED');
    expect(jobs[0].artifact_ref).toBe('documents/integration-create.pdf');
    expect(jobs[0].attempts).toBe(0);
    expect(jobs[0].heartbeat_at).toBeNull();

    const outbox = await dataSource.query(
      `SELECT "event_type", "payload", "status"
       FROM "outbox_message" WHERE "aggregate_id" = $1`,
      [result.jobId],
    );

    expect(outbox).toHaveLength(1);
    expect(outbox[0].event_type).toBe('JobQueued');
    expect(outbox[0].status).toBe('PENDING');
    expect(outbox[0].payload).toEqual({
      job_id: result.jobId,
      artifact_ref: 'documents/integration-create.pdf',
      options: { language: 'spa' },
      external_reference: 'external-integration',
      correlation_id: 'correlation-integration',
    });
  });

  it('rolls back ocr_job when the outbox insert fails', async () => {
    const useCase = new CreateJobUseCase(repository);
    const artifactRef = 'documents/integration-rollback.pdf';

    await dataSource.query(
      'ALTER TABLE "outbox_message" RENAME TO "outbox_message_rollback_tmp"',
    );

    try {
      await expect(
        useCase.execute({
          artifactRef,
          externalReference: null,
          correlationId: 'correlation-rollback',
        }),
      ).rejects.toThrow();
    } finally {
      await dataSource.query(
        'ALTER TABLE "outbox_message_rollback_tmp" RENAME TO "outbox_message"',
      );
    }

    const jobs = await dataSource.query(
      'SELECT "id" FROM "ocr_job" WHERE "artifact_ref" = $1',
      [artifactRef],
    );

    expect(jobs).toHaveLength(0);
  });

  it('runs the engine once when the same message_id is delivered twice', async () => {
    const storage = new InMemoryArtifactStorage();
    const artifactRef = await storage.put(
      new Uint8Array([1, 2, 3]),
      'application/pdf',
    );
    const createUseCase = new CreateJobUseCase(repository);
    const created = await createUseCase.execute({
      artifactRef,
      externalReference: 'external-duplicate',
      correlationId: 'correlation-duplicate',
    });

    const queued = await dataSource.query(
      `SELECT "id" FROM "outbox_message"
       WHERE "aggregate_id" = $1 AND "event_type" = 'JobQueued'`,
      [created.jobId],
    );

    expect(queued).toHaveLength(1);
    const messageId: string = queued[0].id;

    const engine: jest.Mocked<OcrEngine> = {
      recognize: jest.fn().mockResolvedValue({
        text: 'recognized text',
        searchablePdf: new Uint8Array([4, 5, 6]),
        pageCount: 1,
        warnings: [],
      }),
    };
    const processUseCase = new ProcessJobUseCase(repository, storage, engine);

    const first = await processUseCase.execute({
      jobId: created.jobId,
      attempt: 1,
      messageId,
    });
    const second = await processUseCase.execute({
      jobId: created.jobId,
      attempt: 1,
      messageId,
    });

    expect(first.outcome).toBe('succeeded');
    expect(second.outcome).toBe('duplicate');
    expect(engine.recognize).toHaveBeenCalledTimes(1);

    const processed = await dataSource.query(
      'SELECT count(*)::int AS "count" FROM "processed_message"',
    );
    expect(processed[0].count).toBe(1);

    const completed = await dataSource.query(
      `SELECT count(*)::int AS "count" FROM "outbox_message"
       WHERE "aggregate_id" = $1 AND "event_type" = 'OcrCompleted'`,
      [created.jobId],
    );
    expect(completed[0].count).toBe(1);

    const jobs = await dataSource.query(
      `SELECT "status", "attempts", "result_ref", "heartbeat_at"
       FROM "ocr_job" WHERE "id" = $1`,
      [created.jobId],
    );
    expect(jobs[0].status).toBe('SUCCEEDED');
    expect(jobs[0].attempts).toBe(1);
    expect(jobs[0].result_ref).toBe(first.resultRef);
    expect(jobs[0].heartbeat_at).not.toBeNull();
  });
});
