import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { OcrErrorCode } from '../../domain/enums/ocr-error-code.enum';
import { OcrEngineFailure } from '../../domain/errors/ocr-engine-failure.error';
import { ScribeOcrEngine } from './scribe-ocr.engine';

const FIXTURE_DIR = path.join(__dirname, 'fixtures');

async function listOcrTmpDirs(): Promise<string[]> {
  const entries = await fs.readdir(os.tmpdir());
  return entries.filter((entry) => entry.startsWith('ocr-job-'));
}

describe('ScribeOcrEngine', () => {
  const document = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

  it('returns the runner output mapped to the engine result', async () => {
    const engine = new ScribeOcrEngine({
      runnerPath: path.join(FIXTURE_DIR, 'runner-ok.mjs'),
    });

    const result = await engine.recognize({
      document,
      mimeType: 'application/pdf',
      options: { language: 'spa' },
    });

    expect(result.text).toBe('fixture text');
    expect(result.pageCount).toBe(3);
    expect(result.warnings).toEqual(['fixture warning']);
    expect(Buffer.from(result.searchablePdf).toString('utf8')).toBe(
      '%PDF-fixture',
    );
  });

  it('maps encrypted input errors to a permanent ENCRYPTED_PDF failure', async () => {
    const engine = new ScribeOcrEngine({
      runnerPath: path.join(FIXTURE_DIR, 'runner-encrypted.mjs'),
    });

    const failure = await engine
      .recognize({ document, mimeType: 'application/pdf' })
      .then(
        () => {
          throw new Error('expected recognize to fail');
        },
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(OcrEngineFailure);
    expect((failure as OcrEngineFailure).code).toBe(OcrErrorCode.EncryptedPdf);
    expect((failure as OcrEngineFailure).retryable).toBe(false);
  });

  it('maps a killed runner process to a retryable OCR_TIMEOUT failure', async () => {
    const engine = new ScribeOcrEngine({
      runnerPath: path.join(FIXTURE_DIR, 'runner-sleep.mjs'),
      timeoutMs: 500,
    });

    const failure = await engine
      .recognize({ document, mimeType: 'application/pdf' })
      .then(
        () => {
          throw new Error('expected recognize to fail');
        },
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(OcrEngineFailure);
    expect((failure as OcrEngineFailure).code).toBe(OcrErrorCode.OcrTimeout);
    expect((failure as OcrEngineFailure).retryable).toBe(true);
  });

  it('maps generic runner errors to a retryable INTERNAL failure', async () => {
    const engine = new ScribeOcrEngine({
      runnerPath: path.join(FIXTURE_DIR, 'runner-boom.mjs'),
    });

    const failure = await engine
      .recognize({ document, mimeType: 'application/pdf' })
      .then(
        () => {
          throw new Error('expected recognize to fail');
        },
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(OcrEngineFailure);
    expect((failure as OcrEngineFailure).code).toBe(OcrErrorCode.Internal);
    expect((failure as OcrEngineFailure).retryable).toBe(true);
  });

  it('rejects empty documents without touching the filesystem', async () => {
    const engine = new ScribeOcrEngine();
    const before = await listOcrTmpDirs();

    const failure = await engine
      .recognize({ document: new Uint8Array() })
      .then(
        () => {
          throw new Error('expected recognize to fail');
        },
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(OcrEngineFailure);
    expect((failure as OcrEngineFailure).code).toBe(OcrErrorCode.InvalidRequest);
    expect((failure as OcrEngineFailure).retryable).toBe(false);
    expect(await listOcrTmpDirs()).toEqual(before);
  });

  it('removes the ephemeral job directory after a successful run', async () => {
    const engine = new ScribeOcrEngine({
      runnerPath: path.join(FIXTURE_DIR, 'runner-ok.mjs'),
    });
    const before = await listOcrTmpDirs();

    await engine.recognize({ document, mimeType: 'application/pdf' });

    expect(await listOcrTmpDirs()).toEqual(before);
  });

  it('removes the ephemeral job directory after a failed run', async () => {
    const engine = new ScribeOcrEngine({
      runnerPath: path.join(FIXTURE_DIR, 'runner-boom.mjs'),
    });
    const before = await listOcrTmpDirs();

    await engine
      .recognize({ document, mimeType: 'application/pdf' })
      .catch(() => undefined);

    expect(await listOcrTmpDirs()).toEqual(before);
  });
});
