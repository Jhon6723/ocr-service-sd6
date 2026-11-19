import { execInService } from './docker';
import { ocrDbName, ocrDbUser } from './env';

export function findJobIdByCorrelation(
  correlationId: string,
): string | undefined {
  if (!/^[A-Za-z0-9._:-]+$/.test(correlationId)) {
    throw new Error(`Unsafe correlation_id for SQL lookup: ${correlationId}`);
  }

  const sql =
    `SELECT id FROM ocr_job WHERE correlation_id = '${correlationId}' LIMIT 1`;
  const output = execInService('postgres', [
    'psql',
    '-U',
    ocrDbUser,
    '-d',
    ocrDbName,
    '-t',
    '-A',
    '-c',
    sql,
  ]);
  const jobId = output.trim();

  return jobId.length > 0 ? jobId : undefined;
}
