import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { S3ArtifactStorage } from './s3-artifact-storage';
import type { StorageConfig } from '../../../shared/config/storage.config';

const config: StorageConfig = {
  endpoint: 'http://localhost:9000',
  bucket: 'ocr-artifacts',
  accessKey: 'key',
  secretKey: 'secret',
  region: 'us-east-1',
  forcePathStyle: true,
};

function fakeClient(body: Uint8Array | undefined) {
  const send = jest.fn(async (command: unknown) => {
    if (command instanceof GetObjectCommand) {
      return {
        Body:
          body === undefined
            ? undefined
            : { transformToByteArray: async () => body },
      };
    }
    return {};
  });

  return { send } as unknown as ConstructorParameters<
    typeof S3ArtifactStorage
  >[1] & { send: jest.Mock };
}

describe('S3ArtifactStorage', () => {
  it('puts the artifact under the caller key and returns it', async () => {
    const client = fakeClient(undefined);
    const storage = new S3ArtifactStorage(config, client);

    const ref = await storage.put(
      new Uint8Array([1, 2]),
      'application/pdf',
      'outputs/job-1/archive.pdf',
    );

    expect(ref).toBe('outputs/job-1/archive.pdf');
    const command = client.send.mock.calls[0][0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input.Bucket).toBe('ocr-artifacts');
    expect(command.input.Key).toBe('outputs/job-1/archive.pdf');
    expect(command.input.ContentType).toBe('application/pdf');
  });

  it('generates a reference when the caller provides no key', async () => {
    const client = fakeClient(undefined);
    const storage = new S3ArtifactStorage(config, client);

    const ref = await storage.put(new Uint8Array([1]));

    expect(ref).toMatch(/^artifacts\//);
  });

  it('gets the artifact bytes by reference', async () => {
    const client = fakeClient(new Uint8Array([9, 8, 7]));
    const storage = new S3ArtifactStorage(config, client);

    await expect(storage.get('inbox/abc-doc.pdf')).resolves.toEqual(
      new Uint8Array([9, 8, 7]),
    );
    const command = client.send.mock.calls[0][0] as GetObjectCommand;
    expect(command.input.Key).toBe('inbox/abc-doc.pdf');
  });

  it('fails when the reference resolves to an empty body', async () => {
    const client = fakeClient(undefined);
    const storage = new S3ArtifactStorage(config, client);

    await expect(storage.get('missing')).rejects.toThrow(
      'Artifact not found: missing',
    );
  });

  it('pings the bucket with HeadBucket', async () => {
    const client = fakeClient(undefined);
    const storage = new S3ArtifactStorage(config, client);

    await storage.ping();

    const command = client.send.mock.calls[0][0] as HeadBucketCommand;
    expect(command).toBeInstanceOf(HeadBucketCommand);
    expect(command.input.Bucket).toBe('ocr-artifacts');
  });
});
