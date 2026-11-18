/**
 * S3-compatible artifact storage configuration (ADR-0009 claim check).
 *
 * The same variables drive local MinIO (compose) and any managed S3 in
 * deployment:
 *
 * - S3_ENDPOINT: API endpoint (e.g. http://localhost:9000 for compose
 *   MinIO). Absent means the in-memory fallback is used.
 * - S3_BUCKET: shared bucket for input/output artifacts (required with
 *   S3_ENDPOINT).
 * - S3_ACCESS_KEY / S3_SECRET_KEY: credentials (required with S3_ENDPOINT).
 * - S3_REGION: signing region, defaults to us-east-1 (MinIO ignores it).
 * - S3_FORCE_PATH_STYLE: path-style addressing for self-hosted stores,
 *   defaults to true; set to false for virtual-hosted managed S3.
 */
export interface StorageConfig {
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  region: string;
  forcePathStyle: boolean;
}

export function validateStorageConfig(
  env: NodeJS.ProcessEnv = process.env,
): StorageConfig | null {
  const endpoint = env.S3_ENDPOINT?.trim();

  if (!endpoint) {
    return null;
  }

  const bucket = env.S3_BUCKET?.trim();
  if (!bucket) {
    throw new Error('S3_BUCKET is required when S3_ENDPOINT is set');
  }

  const accessKey = env.S3_ACCESS_KEY?.trim();
  const secretKey = env.S3_SECRET_KEY?.trim();
  if (!accessKey || !secretKey) {
    throw new Error(
      'S3_ACCESS_KEY and S3_SECRET_KEY are required when S3_ENDPOINT is set',
    );
  }

  const forcePathStyle = env.S3_FORCE_PATH_STYLE?.trim().toLowerCase();

  return {
    endpoint,
    bucket,
    accessKey,
    secretKey,
    region: env.S3_REGION?.trim() || 'us-east-1',
    forcePathStyle: forcePathStyle !== 'false',
  };
}
