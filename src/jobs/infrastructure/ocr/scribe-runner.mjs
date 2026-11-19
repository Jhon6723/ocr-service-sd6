import * as fs from 'node:fs/promises';
import scribe from 'scribe.js-ocr';

async function main() {
  const [, , inputPath, metaOutPath, pdfOutPath, mode = 'auto', langsCsv = 'spa', produceArchive = 'true'] =
    process.argv;

  if (!inputPath || !metaOutPath) {
    throw new Error('Usage: node scribe-runner.mjs <inputPath> <metaOutPath> <pdfOutPath> <mode> <langsCsv> <produceArchive>');
  }

  const langs = langsCsv
    .split(/[+,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const effectiveLangs = langs.length > 0 ? langs : ['spa'];

  let doc;
  try {
    const raw = await fs.readFile(inputPath);
    if (raw.includes(Buffer.from('/Encrypt'))) {
      throw new Error('Document is encrypted: password required');
    }
    doc = await scribe.openDocument([inputPath]);
    const normalizedMode = mode.toLowerCase();

    if (normalizedMode !== 'skip') {
      const ocrPages =
        normalizedMode === 'redo' || normalizedMode === 'force'
          ? 'all'
          : 'autoShallow';
      const usePDFText =
        normalizedMode === 'redo' || normalizedMode === 'force'
          ? {
              native: { main: false, supp: false },
              ocr: { main: false, supp: false },
            }
          : undefined;
      await doc.recognize({
        langs: effectiveLangs,
        ocrPages,
        ...(usePDFText ? { usePDFText } : {}),
      });
    }

    const text = (await doc.exportData('txt')) ?? '';
    const pageCount = doc.inputData?.pageCount ?? 1;

    let hasArchive = false;
    if (produceArchive === 'true' && pdfOutPath) {
      const pdfArrayBuffer = await doc.exportData('pdf');
      await fs.writeFile(pdfOutPath, Buffer.from(pdfArrayBuffer));
      hasArchive = true;
    }

    await fs.writeFile(
      metaOutPath,
      JSON.stringify({
        text,
        page_count: pageCount,
        has_archive: hasArchive,
        warnings: [],
      }),
      'utf8',
    );
  } finally {
    if (doc) {
      await doc.close().catch(() => {});
    }
    await scribe.terminate().catch(() => {});
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
