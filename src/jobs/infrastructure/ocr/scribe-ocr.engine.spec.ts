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

  describe('input extension from content sniffing', () => {
    const engine = () =>
      new ScribeOcrEngine({ runnerPath: path.join(FIXTURE_DIR, 'runner-ext.mjs') });

    const pngDocument = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
    ]);
    const jpegDocument = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const unknownDocument = new Uint8Array([0x00, 0x01, 0x02, 0x03]);

    it('writes a PNG input with the .png extension', async () => {
      const result = await engine().recognize({ document: pngDocument });

      expect(result.text).toBe('.png');
    });

    it('writes a JPEG input with the .jpg extension', async () => {
      const result = await engine().recognize({ document: jpegDocument });

      expect(result.text).toBe('.jpg');
    });

    it('writes a PDF input with the .pdf extension', async () => {
      const result = await engine().recognize({ document });

      expect(result.text).toBe('.pdf');
    });

    it('prefers an explicit mimeType over the sniffed content', async () => {
      const result = await engine().recognize({
        document: pngDocument,
        mimeType: 'application/pdf',
      });

      expect(result.text).toBe('.pdf');
    });

    it('keeps the .pdf fallback for unknown content without mimeType', async () => {
      const result = await engine().recognize({ document: unknownDocument });

      expect(result.text).toBe('.pdf');
    });
  });
});
