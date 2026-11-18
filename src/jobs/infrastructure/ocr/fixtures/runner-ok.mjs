import * as fs from 'node:fs/promises';

const [, , inputPath, metaOutPath, pdfOutPath, mode, langs, produceArchive] = process.argv;
void inputPath; void mode; void langs;

if (produceArchive === 'true' && pdfOutPath) {
  await fs.writeFile(pdfOutPath, '%PDF-fixture');
}
await fs.writeFile(metaOutPath, JSON.stringify({
  text: 'fixture text',
  page_count: 3,
  has_archive: produceArchive === 'true' && Boolean(pdfOutPath),
  warnings: ['fixture warning'],
}));
