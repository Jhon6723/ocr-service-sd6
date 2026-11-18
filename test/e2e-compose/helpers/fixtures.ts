import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const fixturesDirectory = join(__dirname, '..', 'fixtures');

export function fixtureBase64(name: string): string {
  return readFileSync(join(fixturesDirectory, name)).toString('base64');
}
