import { join } from 'node:path';
import {
  compose,
  execInService,
  waitForServiceHealthy,
} from './helpers/docker';
import { repositoryRoot } from './helpers/env';

jest.setTimeout(300_000);

const rollbackOverride = join(
  repositoryRoot,
  'test/e2e-compose',
  'fixtures',
  'rollback.override.yml',
);

const REGISTRY_PROBE = [
  'import json',
  'import os',
  "os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'paperless.settings')",
  'import django',
  'django.setup()',
  'from paperless.parsers.registry import get_parser_registry',
  'from paperless_acl_parser.parser import AclOcrParser',
  '',
  "score = AclOcrParser.score('application/pdf', 'rollback.pdf')",
  'registry = get_parser_registry()',
  "winner = registry.get_parser_for_file('application/pdf', 'rollback.pdf')",
  'payload = {',
  "    'plugin_score': score,",
  "    'winner_class': getattr(winner, '__name__', None),",
  "    'winner_name': getattr(winner, 'name', None),",
  '}',
  'print(json.dumps(payload))',
  'if score is not None:',
  "    raise SystemExit('AclOcrParser.score must be None with PAPERLESS_ACL_SCORE=0')",
  "if getattr(winner, '__name__', None) != 'RasterisedDocumentParser':",
  "    raise SystemExit('expected RasterisedDocumentParser, got %r' % (winner,))",
].join('\n');

interface RegistryProbeResult {
  plugin_score: number | null;
  winner_class: string | null;
  winner_name: string | null;
}

function recreatePaperless(scoreOverride: boolean): void {
  const overrideArgs = scoreOverride ? ['-f', rollbackOverride] : [];

  compose(
    [
      ...overrideArgs,
      'up',
      '-d',
      '--wait',
      '--no-build',
      '--force-recreate',
      '--no-deps',
      'paperless-webserver',
    ],
    { timeoutMs: 240_000 },
  );
}

describe('E2E Compose - rollback del parser ACL', () => {
  it('con PAPERLESS_ACL_SCORE=0 selecciona el parser Tesseract del monolito', async () => {
    recreatePaperless(true);
    await waitForServiceHealthy('paperless-webserver', 180_000);

    const output = execInService(
      'paperless-webserver',
      ['python3', '-'],
      {},
      REGISTRY_PROBE,
    );
    const lastLine = output.split('\n').filter(Boolean).pop() ?? '{}';
    const result = JSON.parse(lastLine) as RegistryProbeResult;

    expect(result.plugin_score).toBeNull();
    expect(result.winner_class).toBe('RasterisedDocumentParser');
    expect(result.winner_name).toBe('Paperless-ngx Tesseract OCR Parser');
  });

  afterAll(async () => {
    recreatePaperless(false);
    await waitForServiceHealthy('paperless-webserver', 180_000);
  });
});
