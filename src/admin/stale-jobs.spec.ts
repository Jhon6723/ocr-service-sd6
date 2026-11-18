import type { DataSource } from 'typeorm';
import { listStaleJobs, StaleJobsAdmin } from './stale-jobs';

describe('listStaleJobs', () => {
  it('rejects a non-positive maxAgeMinutes without querying', async () => {
    const dataSource = { query: jest.fn() };

    await expect(
      listStaleJobs(dataSource as unknown as DataSource, 0),
    ).rejects.toThrow('maxAgeMinutes must be a positive integer');
    expect(dataSource.query).not.toHaveBeenCalled();
  });

  it('queries QUEUED jobs older than the threshold ordered by updated_at', async () => {
    const query = jest.fn().mockResolvedValue([
      {
        id: 'job-1',
        attempts: 2,
        artifactRef: 'documents/stale.pdf',
        correlationId: 'correlation-1',
        externalReference: 'external-1',
        updatedAt: new Date('2026-11-18T10:00:00Z'),
        ageSeconds: 1800,
      },
    ]);
    const dataSource = { query } as unknown as DataSource;

    const rows = await listStaleJobs(dataSource, 30);

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE "status" = \'QUEUED\''),
      [30],
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('make_interval(mins => $1)'),
      [30],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('job-1');
    expect(rows[0].ageSeconds).toBe(1800);
  });
});

describe('StaleJobsAdmin', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  afterEach(() => {
    process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('fails fast when DATABASE_URL is not configured', async () => {
    delete process.env.DATABASE_URL;

    await expect(new StaleJobsAdmin().list()).rejects.toThrow(
      'DATABASE_URL is required to list stale jobs',
    );
  });
});
