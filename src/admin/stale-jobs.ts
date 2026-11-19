import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from '../shared/config/database-options';

export const DEFAULT_STALE_MAX_AGE_MINUTES = 15;

export interface StaleJobRow {
  id: string;
  attempts: number;
  artifactRef: string;
  correlationId: string;
  externalReference: string | null;
  updatedAt: Date;
  ageSeconds: number;
}

export async function listStaleJobs(
  dataSource: DataSource,
  maxAgeMinutes: number,
): Promise<StaleJobRow[]> {
  if (!Number.isInteger(maxAgeMinutes) || maxAgeMinutes < 1) {
    throw new Error('maxAgeMinutes must be a positive integer');
  }

  return (await dataSource.query(
    `SELECT
       "id",
       "attempts",
       "artifact_ref" AS "artifactRef",
       "correlation_id" AS "correlationId",
       "external_reference" AS "externalReference",
       "updated_at" AS "updatedAt",
       EXTRACT(EPOCH FROM (now() - "updated_at"))::int AS "ageSeconds"
     FROM "ocr_job"
     WHERE "status" = 'QUEUED'
       AND "updated_at" < now() - make_interval(mins => $1)
     ORDER BY "updated_at" ASC`,
    [maxAgeMinutes],
  )) as StaleJobRow[];
}

export class StaleJobsAdmin {
  async list(
    maxAgeMinutes: number = DEFAULT_STALE_MAX_AGE_MINUTES,
  ): Promise<StaleJobRow[]> {
    const databaseUrl = process.env.DATABASE_URL?.trim();

    if (!databaseUrl) {
      throw new Error('DATABASE_URL is required to list stale jobs');
    }

    const dataSource = new DataSource(buildDataSourceOptions(databaseUrl));
    await dataSource.initialize();

    try {
      return await listStaleJobs(dataSource, maxAgeMinutes);
    } finally {
      await dataSource.destroy();
    }
  }
}
