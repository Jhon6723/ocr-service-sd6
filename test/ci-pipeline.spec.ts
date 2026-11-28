import { accessSync, constants, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repositoryRoot = resolve(__dirname, '..');

function extractBlock(yaml: string, name: string): string {
  const start = yaml.indexOf(`${name}:\n`);
  if (start === -1) {
    throw new Error(`Missing block ${name} in .gitlab-ci.yml`);
  }
  return yaml.slice(start).split(/\n(?=[^\s#])/)[0] ?? '';
}

describe('CI/CD pipeline and prototype/ci-cd contract', () => {
  const rootPipeline = readFileSync(
    join(repositoryRoot, '.gitlab-ci.yml'),
    'utf8',
  );
  const pkg = JSON.parse(
    readFileSync(join(repositoryRoot, 'package.json'), 'utf8'),
  ) as { scripts: Record<string, string> };

  it('enforces blocking test stage before immutable image promotion', () => {
    expect(extractBlock(rootPipeline, 'stages')).toMatch(
      /- build\s+- test\s+- deploy/,
    );
    expect(extractBlock(rootPipeline, 'build_image')).toContain(
      '--provenance=false',
    );
    expect(extractBlock(rootPipeline, 'build_image')).toContain(
      'dotenv: candidate.env',
    );

    for (const job of ['verify_code', 'smoke_image', 'publish_image']) {
      const block = extractBlock(rootPipeline, job);
      expect(block).not.toMatch(/^ {2}(?:needs|allow_failure|when|rules):/m);
      expect(block).toContain(
        `stage: ${job === 'publish_image' ? 'deploy' : 'test'}`,
      );
    }

    const verifyBlock = extractBlock(rootPipeline, 'verify_code');
    expect(verifyBlock).toContain('npm run typecheck');
    expect(verifyBlock).toContain('npm run build');
    expect(verifyBlock).toContain('npm run lint');
    expect(verifyBlock).toContain('npm test -- --ci');
    expect(verifyBlock).toContain('npm run test:e2e:api');
  });

  it('prevents test:e2e:api from silently passing when no E2E specs match', () => {
    expect(pkg.scripts['test:e2e:api']).toBeDefined();
    expect(pkg.scripts['test:e2e:api']).toContain('test/jest-e2e.json');
    expect(pkg.scripts['test:e2e:api']).not.toContain('--passWithNoTests');
  });

  it('keeps prototype/ci-cd/pipelines/ocr-service.gitlab-ci.yml synchronized with .gitlab-ci.yml', () => {
    const mirrorPipeline = readFileSync(
      join(
        repositoryRoot,
        'prototype',
        'ci-cd',
        'pipelines',
        'ocr-service.gitlab-ci.yml',
      ),
      'utf8',
    );
    expect(mirrorPipeline).toBe(rootPipeline);
  });

  it('ships executable orchestration and health verification scripts under prototype/ci-cd/', () => {
    for (const script of [
      'deploy.sh',
      'local-stack.sh',
      'verify-stack-health.sh',
    ]) {
      expect(() =>
        accessSync(
          join(repositoryRoot, 'prototype', 'ci-cd', script),
          constants.X_OK,
        ),
      ).not.toThrow();
    }
  });
});
