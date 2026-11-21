import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const [, , inputPath, metaOutPath] = process.argv;

if (!inputPath || !metaOutPath) {
  throw new Error(
    'Usage: node runner-ext.mjs <inputPath> <metaOutPath>',
  );
}

const extension = path.extname(inputPath);

await fs.writeFile(
  metaOutPath,
  JSON.stringify({
    text: extension,
    page_count: 1,
    has_archive: false,
    warnings: [],
  }),
  'utf8',
);
