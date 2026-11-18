import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { S3ArtifactStorage } from '../../src/jobs/infrastructure/storage/s3-artifact-storage';
import { validateStorageConfig } from '../../src/shared/config/storage.config';

/**
 * Real object-storage integration for the claim check (ADR-0009, #45).
 *
 * Runs only when the S3_* environment points at a reachable S3-compatible
 * store (docker compose up minio); otherwise the suite skips like the
 * PostgreSQL and AMQP suites so CI does not need the container.
 */
const config = validateStorageConfig();
const describeIfMinio = config ? describe : describe.skip;

describeIfMinio('MinIO artifact storage (real S3)', () => {
  const storage = new S3ArtifactStorage(config!);
  const client = new S3Client({
    endpoint: config!.endpoint,
    region: config!.region,
    forcePathStyle: config!.forcePathStyle,
    credentials: {
      accessKeyId: config!.accessKey,
      secretAccessKey: config!.secretKey,
    },
  });
  const keys: string[] = [];

  afterAll(async () => {
    await Promise.all(
      keys.map((Key) =>
        client.send(
          new DeleteObjectCommand({ Bucket: config!.bucket, Key }),
        ),
      ),
    );
    client.destroy();
  });

  it('pings the shared bucket', async () => {
    await expect(storage.ping()).resolves.toBeUndefined();
  });

  it('round-trips an input artifact under the inbox convention', async () => {
    const key = `inbox/it-${Date.now()}-sample.pdf`;
    keys.push(key);
    const payload = new Uint8Array([37, 80, 68, 70, 1, 2, 3]);

    const ref = await storage.put(payload, 'application/pdf', key);

    expect(ref).toBe(key);
    await expect(storage.get(ref)).resolves.toEqual(payload);
  });

  it('round-trips an output artifact under the outputs convention', async () => {
    const key = `outputs/it-${Date.now()}/archive.pdf`;
    keys.push(key);
    const payload = new Uint8Array([9, 9, 9]);

    const ref = await storage.put(payload, 'application/pdf', key);

    expect(ref).toBe(key);
    await expect(storage.get(ref)).resolves.toEqual(payload);
  });

  it('generates a reference when the caller provides none', async () => {
    const ref = await storage.put(new Uint8Array([1]), 'text/plain');
    keys.push(ref);

    expect(ref).toMatch(/^artifacts\//);
    await expect(storage.get(ref)).resolves.toEqual(new Uint8Array([1]));
  });

  it('rejects a reference that does not exist', async () => {
    await expect(storage.get('inbox/definitely-missing')).rejects.toThrow();
  });
});
