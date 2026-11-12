import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import * as ts from 'typescript';

/**
 * Rules verified by this suite:
 * 1. Files under src/jobs/domain never import @nestjs/*.
 * 2. Files under src/jobs/domain never import src/jobs/infrastructure, whether
 *    the import uses a relative path or a tsconfig path alias.
 * 3. Production files under src never import acl-service.
 * 4. Production files under src never import paperless-legacy.
 * 5. Production files under src never import modules from pocs/.
 *
 * Only real module specifiers are inspected: ES imports, re-exports, import(),
 * require() and import-equals declarations. The TypeScript AST ignores comments
 * and ordinary strings, so text that looks like an import does not create a
 * false positive. Relative paths and aliases declared in
 * compilerOptions.paths are resolved before checking layer boundaries.
 */

interface AliasConfig {
  baseUrl: string;
  paths: Record<string, string[]>;
}

interface ModuleReference {
  specifier: string;
  line: number;
}

interface Violation {
  file: string;
  line: number;
  specifier: string;
  rule: string;
}

const repositoryRoot = resolve(__dirname, '..');
const sourceRoot = join(repositoryRoot, 'src');
const domainRoot = join(sourceRoot, 'jobs', 'domain');
const infrastructureRoot = join(sourceRoot, 'jobs', 'infrastructure');
const pocsRoot = join(repositoryRoot, 'pocs');

function loadAliasConfig(): AliasConfig {
  const raw = JSON.parse(
    readFileSync(join(repositoryRoot, 'tsconfig.json'), 'utf8'),
  ) as {
    compilerOptions?: {
      baseUrl?: string;
      paths?: Record<string, string[]>;
    };
  };
  const compilerOptions = raw.compilerOptions ?? {};

  return {
    baseUrl: resolve(repositoryRoot, compilerOptions.baseUrl ?? '.'),
    paths: compilerOptions.paths ?? {},
  };
}

function listTypeScriptFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);

    if (statSync(path).isDirectory()) {
      return listTypeScriptFiles(path);
    }

    return path.endsWith('.ts') ? [path] : [];
  });
}

function collectModuleReferences(sourceFile: ts.SourceFile): ModuleReference[] {
  const references: ModuleReference[] = [];

  const add = (node: ts.Node, specifier: string | undefined): void => {
    if (!specifier) {
      return;
    }

    const { line } = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    );
    references.push({ specifier, line: line + 1 });
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      add(node.moduleReference.expression, node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport =
        node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const firstArgument = node.arguments[0];

      if (
        (isDynamicImport || isRequire) &&
        firstArgument &&
        ts.isStringLiteral(firstArgument)
      ) {
        add(firstArgument, firstArgument.text);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return references;
}

function parseModuleReferences(sourceText: string): ModuleReference[] {
  const sourceFile = ts.createSourceFile(
    'inline.ts',
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  return collectModuleReferences(sourceFile);
}

function extractModuleReferences(filePath: string): ModuleReference[] {
  const sourceFile = ts.createSourceFile(
    filePath,
    readFileSync(filePath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  return collectModuleReferences(sourceFile);
}

function matchAlias(pattern: string, specifier: string): string | null {
  const wildcardIndex = pattern.indexOf('*');

  if (wildcardIndex === -1) {
    return pattern === specifier ? '' : null;
  }

  const prefix = pattern.slice(0, wildcardIndex);
  const suffix = pattern.slice(wildcardIndex + 1);

  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) {
    return null;
  }

  return specifier.slice(prefix.length, specifier.length - suffix.length);
}

function resolveLocalModule(
  filePath: string,
  specifier: string,
  aliases: AliasConfig,
): string | null {
  if (specifier.startsWith('.')) {
    return resolve(dirname(filePath), specifier);
  }

  if (isAbsolute(specifier)) {
    return resolve(specifier);
  }

  const aliasEntries = Object.entries(aliases.paths).sort(
    ([left], [right]) => right.length - left.length,
  );

  for (const [pattern, targets] of aliasEntries) {
    const wildcard = matchAlias(pattern, specifier);
    const target = targets[0];

    if (wildcard !== null && target) {
      return resolve(aliases.baseUrl, target.replace('*', wildcard));
    }
  }

  if (specifier.startsWith('src/') || specifier.startsWith('pocs/')) {
    return resolve(aliases.baseUrl, specifier);
  }

  return null;
}

function isInside(parent: string, child: string): boolean {
  const relativePath = relative(parent, child);

  return (
    relativePath === '' ||
    (!relativePath.startsWith('..') && !isAbsolute(relativePath))
  );
}

function hasPathSegment(path: string, segment: string): boolean {
  return path.replace(/\\/g, '/').split('/').includes(segment);
}

function findViolations(
  files: string[],
  aliases: AliasConfig,
  check: (
    file: string,
    reference: ModuleReference,
    resolvedModule: string | null,
  ) => string | null,
): Violation[] {
  const violations: Violation[] = [];

  for (const file of files) {
    for (const reference of extractModuleReferences(file)) {
      const resolvedModule = resolveLocalModule(
        file,
        reference.specifier,
        aliases,
      );
      const rule = check(file, reference, resolvedModule);

      if (rule) {
        violations.push({
          file: relative(repositoryRoot, file),
          line: reference.line,
          specifier: reference.specifier,
          rule,
        });
      }
    }
  }

  return violations;
}

const aliases = loadAliasConfig();
const domainFiles = listTypeScriptFiles(domainRoot);
const productionFiles = listTypeScriptFiles(sourceRoot).filter(
  (file) => !file.endsWith('.spec.ts'),
);

describe('architecture dependency rules', () => {
  it('finds production and domain files to inspect', () => {
    expect(productionFiles.length).toBeGreaterThan(0);
    expect(domainFiles.length).toBeGreaterThan(0);
  });

  it('keeps the domain free of NestJS imports', () => {
    const violations = findViolations(
      domainFiles,
      aliases,
      (_file, reference) =>
        reference.specifier === '@nestjs' ||
        reference.specifier.startsWith('@nestjs/')
          ? 'domain must not import NestJS'
          : null,
    );

    expect(violations).toEqual([]);
  });

  it('keeps the domain free of infrastructure imports through relative paths or aliases', () => {
    const violations = findViolations(
      domainFiles,
      aliases,
      (_file, _reference, resolvedModule) =>
        resolvedModule && isInside(infrastructureRoot, resolvedModule)
          ? 'domain must not import infrastructure'
          : null,
    );

    expect(violations).toEqual([]);
  });

  it('does not depend on acl-service from production source', () => {
    const violations = findViolations(
      productionFiles,
      aliases,
      (_file, reference, resolvedModule) =>
        hasPathSegment(reference.specifier, 'acl-service') ||
        (resolvedModule !== null &&
          hasPathSegment(resolvedModule, 'acl-service'))
          ? 'production code must not depend on acl-service'
          : null,
    );

    expect(violations).toEqual([]);
  });

  it('does not depend on paperless-legacy from production source', () => {
    const violations = findViolations(
      productionFiles,
      aliases,
      (_file, reference, resolvedModule) =>
        hasPathSegment(reference.specifier, 'paperless-legacy') ||
        (resolvedModule !== null &&
          hasPathSegment(resolvedModule, 'paperless-legacy'))
          ? 'production code must not depend on paperless-legacy'
          : null,
    );

    expect(violations).toEqual([]);
  });

  it('does not import production code from pocs', () => {
    const violations = findViolations(
      productionFiles,
      aliases,
      (_file, reference, resolvedModule) =>
        hasPathSegment(reference.specifier, 'pocs') ||
        (resolvedModule !== null &&
          (hasPathSegment(resolvedModule, 'pocs') ||
            isInside(pocsRoot, resolvedModule)))
          ? 'production code must not import from pocs'
          : null,
    );

    expect(violations).toEqual([]);
  });

  it('resolves tsconfig aliases before applying layer rules', () => {
    const syntheticAliases: AliasConfig = {
      baseUrl: sourceRoot,
      paths: { '@app/*': ['*'] },
    };
    const resolvedModule = resolveLocalModule(
      join(domainRoot, 'entities', 'ocr-job.ts'),
      '@app/jobs/infrastructure/index',
      syntheticAliases,
    );

    expect(resolvedModule).toBe(join(infrastructureRoot, 'index'));
  });

  it('ignores import-like text in comments and ordinary strings', () => {
    const references = parseModuleReferences(`
      // import { Module } from '@nestjs/common';
      const text = "import x from 'pocs/foo'";
      const other = 'require("acl-service")';
    `);

    expect(references).toEqual([]);
  });

  it('detects real module specifiers across supported syntax', () => {
    const references = parseModuleReferences(`
      import { Module } from '@nestjs/common';
      export { helper } from '../infrastructure/helper';
      const dynamicModule = import('pocs/dynamic');
      const requiredModule = require('acl-service');
      import legacy = require('paperless-legacy');
    `);

    expect(references.map((reference) => reference.specifier)).toEqual([
      '@nestjs/common',
      '../infrastructure/helper',
      'pocs/dynamic',
      'acl-service',
      'paperless-legacy',
    ]);
  });
});
