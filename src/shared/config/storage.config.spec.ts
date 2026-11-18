import { validateStorageConfig } from './storage.config';

describe('validateStorageConfig', () => {
  it('returns null when S3_ENDPOINT is absent', () => {
    expect(validateStorageConfig({})).toBeNull();
  });

  it('builds the config with MinIO defaults (path style, us-east-1)', () => {
    expect(
      validateStorageConfig({
        S3_ENDPOINT: 'http://localhost:9000',
        S3_BUCKET: 'ocr-artifacts',
        S3_ACCESS_KEY: 'minioadmin',
        S3_SECRET_KEY: 'minioadmin',
      }),
    ).toEqual({
      endpoint: 'http://localhost:9000',
      bucket: 'ocr-artifacts',
      accessKey: 'minioadmin',
      secretKey: 'minioadmin',
      region: 'us-east-1',
      forcePathStyle: true,
    });
  });

  it('honours S3_REGION and S3_FORCE_PATH_STYLE=false for managed S3', () => {
    expect(
      validateStorageConfig({
        S3_ENDPOINT: 'https://s3.eu-west-1.amazonaws.com',
        S3_BUCKET: 'prod-artifacts',
        S3_ACCESS_KEY: 'AKIA...',
        S3_SECRET_KEY: 'secret',
        S3_REGION: 'eu-west-1',
        S3_FORCE_PATH_STYLE: 'false',
      }),
    ).toMatchObject({ region: 'eu-west-1', forcePathStyle: false });
  });

  it('requires S3_BUCKET when S3_ENDPOINT is set', () => {
    expect(() =>
      validateStorageConfig({
        S3_ENDPOINT: 'http://localhost:9000',
        S3_ACCESS_KEY: 'a',
        S3_SECRET_KEY: 'b',
      }),
    ).toThrow('S3_BUCKET is required');
  });

  it('requires both credentials when S3_ENDPOINT is set', () => {
    expect(() =>
      validateStorageConfig({
        S3_ENDPOINT: 'http://localhost:9000',
        S3_BUCKET: 'ocr-artifacts',
      }),
    ).toThrow('S3_ACCESS_KEY and S3_SECRET_KEY are required');
  });
});
