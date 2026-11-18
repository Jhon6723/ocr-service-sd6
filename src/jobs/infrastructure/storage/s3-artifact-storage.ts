import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import type { ArtifactStorage } from '../../domain/ports/artifact-storage.port';
import type { StorageConfig } from '../../../shared/config/storage.config';

/**
 * S3-compatible ArtifactStorage (ADR-0009 claim check). References are
 * object keys inside the shared bucket; inputs arrive as inbox/{uuid}
 * uploaded by the ACL and outputs follow outputs/{job_id}/archive.pdf.
 */
export class S3ArtifactStorage implements ArtifactStorage {
  private readonly client: S3Client;

  constructor(
    private readonly config: StorageConfig,
    client?: S3Client,
  ) {
    this.client =
      client ??
      new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        forcePathStyle: config.forcePathStyle,
        credentials: {
          accessKeyId: config.accessKey,
          secretAccessKey: config.secretKey,
        },
      });
  }

  async put(
    data: Uint8Array,
    contentType?: string,
    key?: string,
  ): Promise<string> {
    const reference = key?.trim() || `artifacts/${randomUUID()}`;

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: reference,
        Body: data,
        ContentType: contentType,
      }),
    );

    return reference;
  }

  async get(reference: string): Promise<Uint8Array> {
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: reference,
      }),
    );

    if (response.Body === undefined) {
      throw new Error(`Artifact not found: ${reference}`);
    }

    return response.Body.transformToByteArray();
  }

  /** Readiness probe: the bucket must be reachable and readable. */
  async ping(): Promise<void> {
    await this.client.send(
      new HeadBucketCommand({ Bucket: this.config.bucket }),
    );
  }
}
