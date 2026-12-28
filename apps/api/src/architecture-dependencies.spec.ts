import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const sourceRoot = resolve(import.meta.dirname);
const acceptedContexts = new Set([
  'group-management',
  'expense-recording',
  'settlement',
]);

type ContextLayer =
  'domain' | 'application' | 'presentation' | 'infrastructure';

type ModuleRole =
  | Readonly<{
      kind: 'context';
      context: string;
      layer: ContextLayer;
    }>
  | Readonly<{ kind: 'shared-domain' }>
  | Readonly<{ kind: 'shared-application' }>
  | Readonly<{ kind: 'shared-infrastructure' }>
  | Readonly<{ kind: 'shared-presentation'; generated: boolean }>
  | Readonly<{ kind: 'authentication-http' }>
  | Readonly<{ kind: 'development-composition' }>
  | Readonly<{ kind: 'composition' }>
  | Readonly<{ kind: 'test' }>
  | Readonly<{ kind: 'unknown' }>;

type ModuleReference = Readonly<{
  specifier: string;
  line: number;
  analyzable: boolean;
}>;

const normalize = (path: string): string => path.split(sep).join('/');

const relativeToSource = (path: string): string =>
  normalize(relative(sourceRoot, path));

const isTestModulePath = (relativePath: string): boolean =>
  relativePath.endsWith('.spec.ts') ||
  relativePath.endsWith('.test.ts') ||
  relativePath.includes('/test/') ||
  relativePath.startsWith('test/') ||
  relativePath.includes('/__tests__/') ||
  relativePath.startsWith('__tests__/');

const classifyModule = (path: string): ModuleRole => {
  const relativePath = relativeToSource(path);

  if (isTestModulePath(relativePath)) {
    return { kind: 'test' };
  }

  if (relativePath.startsWith('../dev/'))
    return { kind: 'development-composition' };

  if (
    relativePath === 'app.ts' ||
    relativePath === 'main.ts' ||
    relativePath === 'http-server-lifecycle.ts' ||
    relativePath === 'recipient-invitation-runtime.ts'
  ) {
    return { kind: 'composition' };
  }

  if (relativePath.startsWith('shared/domain/')) {
    return { kind: 'shared-domain' };
  }

  if (relativePath.startsWith('shared/application/')) {
    return { kind: 'shared-application' };
  }

  if (relativePath.startsWith('shared/infrastructure/')) {
    return { kind: 'shared-infrastructure' };
  }

  if (relativePath.startsWith('presentation/graphql/')) {
    return {
      kind: 'shared-presentation',
      generated: relativePath.startsWith('presentation/graphql/generated/'),
    };
  }

  if (relativePath.startsWith('presentation/http/authentication/')) {
    return { kind: 'authentication-http' };
  }

  const [context, layer] = relativePath.split('/');
  if (
    context !== undefined &&
    layer !== undefined &&
    acceptedContexts.has(context) &&
    ['domain', 'application', 'presentation', 'infrastructure'].includes(layer)
  ) {
    return {
      kind: 'context',
      context,
      layer: layer as ContextLayer,
    };
  }

  return { kind: 'unknown' };
};

const collectModuleReferences = (
  sourceFile: ts.SourceFile,
): ModuleReference[] => {
  const references: ModuleReference[] = [];

  const addReference = (literal: ts.StringLiteralLike) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(
      literal.getStart(sourceFile),
    );
    references.push({
      specifier: literal.text,
      line: line + 1,
      analyzable: true,
    });
  };

  const addNonLiteralReference = (node: ts.Node) => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile),
    );
    references.push({
      specifier: '<non-literal-dynamic-import>',
      line: line + 1,
      analyzable: false,
    });
  };

  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      addReference(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression !== undefined &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      addReference(node.moduleReference.expression);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === 'require'))
    ) {
      const argument = node.arguments[0];
      if (argument !== undefined && ts.isStringLiteralLike(argument)) {
        addReference(argument);
      } else {
        addNonLiteralReference(node);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return references;
};

const isExternalSpecifier = (specifier: string): boolean =>
  !specifier.startsWith('.') && !specifier.startsWith('/');

const validateProductionModuleLocation = (path: string): string | null => {
  const role = classifyModule(path);
  if (role.kind === 'unknown') {
    return `${relativeToSource(path)} is outside the accepted context and layer layout`;
  }
  if (role.kind === 'test') {
    return `${relativeToSource(path)} is a test module in the production scan`;
  }
  return null;
};

/**
 * Context Presentationが参照できる共通GraphQLの契約（認証能力の型、専用leaseの入口の型、公開Error）。
 * 専用leaseの入口はADR recipient-invitation-public-contract §13（#337）で足した。
 */
const sharedGraphQLContracts: readonly string[] = [
  'presentation/graphql/authenticated-operation.ts',
  'presentation/graphql/session-bound-operation.ts',
  'presentation/graphql/public-graphql-error.ts',
];

const validateDependency = (
  sourcePath: string,
  specifier: string,
  resolvedPath?: string,
): string | null => {
  const source = classifyModule(sourcePath);
  const sourceViolation = validateProductionModuleLocation(sourcePath);
  if (sourceViolation !== null) {
    return sourceViolation;
  }
  if (source.kind === 'unknown' || source.kind === 'test') {
    return `${relativeToSource(sourcePath)} is not production code`;
  }

  if (isExternalSpecifier(specifier)) {
    if (
      specifier === 'google-auth-library' ||
      specifier.startsWith('google-auth-library/')
    ) {
      return specifier === 'google-auth-library' &&
        relativeToSource(sourcePath) ===
          'shared/infrastructure/authentication/google-id-token-verifier.ts'
        ? null
        : `${relativeToSource(sourcePath)}はGoogle SDKの許可済みAdapterではない`;
    }
    if (source.kind === 'shared-infrastructure') {
      return specifier === 'node:crypto' ||
        (specifier === 'node:net' &&
          relativeToSource(sourcePath) ===
            'shared/infrastructure/authentication/postgres/postgres-authentication-http-rate.ts') ||
        (specifier === 'pg' &&
          relativeToSource(sourcePath).startsWith(
            'shared/infrastructure/authentication/postgres/',
          ))
        ? null
        : `shared infrastructure must not depend on unapproved external module ${specifier}`;
    }
    if (source.kind === 'authentication-http')
      return 'authentication HTTP must use application ports only';
    if (
      source.kind === 'shared-domain' ||
      source.kind === 'shared-application' ||
      (source.kind === 'context' &&
        (source.layer === 'domain' || source.layer === 'application'))
    ) {
      return `${relativeToSource(sourcePath)} must not depend on external module ${specifier}`;
    }
    return null;
  }

  if (resolvedPath === undefined) {
    return `${relativeToSource(sourcePath)} has unresolved local import ${specifier}`;
  }

  const target = classifyModule(resolvedPath);
  if (target.kind === 'test') {
    return `${relativeToSource(sourcePath)} must not depend on test module ${relativeToSource(resolvedPath)}`;
  }
  if (target.kind === 'unknown') {
    return `${relativeToSource(sourcePath)} depends on unclassified module ${relativeToSource(resolvedPath)}`;
  }
  if (
    target.kind === 'development-composition' &&
    source.kind !== 'development-composition'
  )
    return 'production must not depend on development composition';
  if (source.kind === 'development-composition') return null;
  if (source.kind === 'composition') {
    return null;
  }
  if (source.kind === 'shared-domain') {
    return target.kind === 'shared-domain'
      ? null
      : 'shared domain may depend only on shared domain';
  }
  if (source.kind === 'shared-application') {
    return target.kind === 'shared-application'
      ? null
      : 'shared application may depend only on shared application';
  }
  if (source.kind === 'shared-infrastructure') {
    return target.kind === 'shared-infrastructure' ||
      target.kind === 'shared-application'
      ? null
      : 'shared infrastructure may depend only on shared infrastructure or shared application';
  }
  if (source.kind === 'shared-presentation') {
    // 本人性・CSRFは共通GraphQLへ集約し、認証Application（型・Port）だけを参照させる。
    return target.kind === 'shared-presentation' ||
      (target.kind === 'context' && target.layer === 'presentation') ||
      (target.kind === 'shared-application' &&
        relativeToSource(resolvedPath).startsWith(
          'shared/application/authentication/',
        ))
      ? null
      : 'shared GraphQL may depend only on shared/context presentation or authentication application';
  }

  if (source.kind === 'authentication-http') {
    return target.kind === 'authentication-http' ||
      (target.kind === 'shared-application' &&
        relativeToSource(resolvedPath).startsWith(
          'shared/application/authentication/',
        ))
      ? null
      : 'authentication HTTP must use its presentation or authentication application ports';
  }

  if (target.kind === 'context' && target.context !== source.context) {
    return `${source.context} must not depend on ${target.context} internals`;
  }

  if (source.layer === 'domain') {
    return target.kind === 'shared-domain' ||
      (target.kind === 'context' && target.layer === 'domain')
      ? null
      : `${source.context} domain has an inward dependency violation`;
  }
  if (source.layer === 'application') {
    return target.kind === 'shared-domain' ||
      target.kind === 'shared-application' ||
      (target.kind === 'context' &&
        ['application', 'domain'].includes(target.layer))
      ? null
      : `${source.context} application has an inward dependency violation`;
  }
  if (source.layer === 'presentation') {
    return (target.kind === 'shared-presentation' &&
      (target.generated ||
        sharedGraphQLContracts.includes(relativeToSource(resolvedPath)))) ||
      (target.kind === 'context' &&
        ['presentation', 'application'].includes(target.layer))
      ? null
      : `${source.context} presentation must call its application layer`;
  }

  return target.kind === 'shared-infrastructure' ||
    target.kind === 'shared-application' ||
    (target.kind === 'context' &&
      ['infrastructure', 'application', 'domain'].includes(target.layer))
    ? null
    : `${source.context} infrastructure has an inward dependency violation`;
};

const listTypeScriptFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = resolve(directory, entry.name);
      return entry.isDirectory() ? listTypeScriptFiles(path) : [path];
    })
    .filter((path) => path.endsWith('.ts'))
    .sort();

const loadCompilerOptions = (): ts.CompilerOptions => {
  const configPath = resolve(sourceRoot, '../tsconfig.json');
  const config = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  if (config.error !== undefined) {
    throw new Error(
      ts.flattenDiagnosticMessageText(config.error.messageText, '\n'),
    );
  }
  return ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    dirname(configPath),
  ).options;
};

const findArchitectureViolations = (): string[] => {
  const compilerOptions = loadCompilerOptions();
  const productionFiles = [
    ...listTypeScriptFiles(sourceRoot),
    ...listTypeScriptFiles(resolve(sourceRoot, '../dev')),
  ].filter(
    (path) =>
      !isTestModulePath(relativeToSource(path)) &&
      !normalize(path).includes('/presentation/graphql/generated/'),
  );
  const violations: string[] = [];

  for (const path of productionFiles) {
    const sourceViolation = validateProductionModuleLocation(path);
    if (sourceViolation !== null) {
      violations.push(sourceViolation);
      continue;
    }

    const sourceFile = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );

    for (const reference of collectModuleReferences(sourceFile)) {
      if (!reference.analyzable) {
        violations.push(
          `${relativeToSource(path)} has non-literal dynamic import:${reference.line}`,
        );
        continue;
      }
      const resolved = isExternalSpecifier(reference.specifier)
        ? undefined
        : ts.resolveModuleName(
            reference.specifier,
            path,
            compilerOptions,
            ts.sys,
          ).resolvedModule?.resolvedFileName;
      const violation = validateDependency(path, reference.specifier, resolved);
      if (violation !== null) {
        violations.push(`${violation}:${reference.line}`);
      }
    }
  }

  return violations;
};

const fixturePath = (relativePath: string): string =>
  resolve(sourceRoot, relativePath);

const reachableModules = (entries: readonly string[]): Set<string> => {
  const compilerOptions = loadCompilerOptions();
  const reached = new Set<string>();
  const pending = [...entries];
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (reached.has(path)) continue;
    reached.add(path);
    const sourceFile = ts.createSourceFile(
      path,
      readFileSync(path, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    for (const reference of collectModuleReferences(sourceFile)) {
      if (!reference.analyzable || isExternalSpecifier(reference.specifier))
        continue;
      const resolved = ts.resolveModuleName(
        reference.specifier,
        path,
        compilerOptions,
        ts.sys,
      ).resolvedModule?.resolvedFileName;
      if (resolved !== undefined && !resolved.includes('/node_modules/'))
        pending.push(resolved);
    }
  }
  return reached;
};

describe('API architecture dependencies', () => {
  it('コード保守の読取・window・Port・guardを通常入口とコードRuntimeへwireしない', () => {
    const normalEntries = [
      'main.ts',
      'app.ts',
      '../dev/main.ts',
      '../dev/migrate.ts',
    ].map(fixturePath);
    const runtime = fixturePath('recipient-invitation-runtime.ts');
    const normal = reachableModules(normalEntries);
    const keyState = fixturePath(
      'shared/infrastructure/authentication/postgres/authentication-key-state.ts',
    );
    const retention = fixturePath(
      'shared/application/authentication/authentication-retention-policy.ts',
    );
    // 探索が入口の外へ届かなければ、次の検査は何も証明しない。
    expect(normal.has(keyState)).toBe(true);
    // 招待Runtimeは使い捨て開発Compositionだけが組む（#338）。通常main・Migrationからは到達しない。
    expect(
      reachableModules(['main.ts', 'app.ts'].map(fixturePath)).has(runtime),
    ).toBe(false);
    expect(
      reachableModules([fixturePath('../dev/migrate.ts')]).has(runtime),
    ).toBe(false);
    expect(reachableModules([fixturePath('../dev/main.ts')]).has(runtime)).toBe(
      true,
    );

    const users = [...reachableModules([...normalEntries, runtime])].filter(
      (path) =>
        path !== keyState &&
        path !== retention &&
        /readRecipientCodeMaintenanceKeyState|readRecipientCodeRestoreKeyState|recipientCodeRetentionWindow|RecipientCodeMaintenancePort|guardRecipientCodeMaintenance|createRecipientCodeRestoreDiscard|createPostgresRecipientCodeRestore/.test(
          readFileSync(path, 'utf8'),
        ),
    );
    expect(users.map(relativeToSource)).toEqual([]);
  });

  it('Session credential handleを開ける本番Codeは専用lease Adapterだけにする', () => {
    const owner = fixturePath(
      'shared/application/authentication/session-credential.ts',
    );
    const lease = fixturePath(
      'shared/infrastructure/authentication/postgres/postgres-recipient-code-leases.ts',
    );
    const openers = [
      ...listTypeScriptFiles(sourceRoot),
      ...listTypeScriptFiles(resolve(sourceRoot, '../dev')),
    ].filter(
      (path) =>
        !isTestModulePath(relativeToSource(path)) &&
        path !== owner &&
        /openSessionCredential/.test(readFileSync(path, 'utf8')),
    );
    // 探索が空振りしていないことを、許可したAdapterの参照で確かめる。
    expect(openers).toContain(lease);
    expect(
      openers.filter((path) => path !== lease).map(relativeToSource),
    ).toEqual([]);
  });

  it('招待コード内部FactoryだけをCompositionとして許可しContext/共有からの逆依存を拒否する', () => {
    const root = fixturePath('recipient-invitation-runtime.ts');
    const adapter = fixturePath(
      'shared/infrastructure/authentication/postgres/postgres-recipient-code-consumer.ts',
    );
    expect(validateDependency(root, './adapter.js', adapter)).toBeNull();
    for (const source of [
      'shared/application/authentication/recipient-code-ports.ts',
      'shared/infrastructure/authentication/postgres/postgres-recipient-code-leases.ts',
      'group-management/application/use-cases/registered-recipient-invitation-service.ts',
      'group-management/infrastructure/postgres/enlisted-group-repository.ts',
    ]) {
      expect(
        validateDependency(fixturePath(source), './runtime.js', root),
      ).not.toBeNull();
    }
    expect(
      validateProductionModuleLocation(fixturePath('other-runtime.ts')),
    ).not.toBeNull();
  });
  it('Group ManagementをContext単位に配置し、依存方向を守る', () => {
    expect(existsSync(fixturePath('group-management/domain/group.ts'))).toBe(
      true,
    );
    expect(
      existsSync(
        fixturePath('group-management/application/group-command-service.ts'),
      ),
    ).toBe(true);
    expect(existsSync(fixturePath('shared/domain/money.ts'))).toBe(true);
    expect(existsSync(fixturePath('domain'))).toBe(false);
    expect(existsSync(fixturePath('application'))).toBe(false);
    expect(findArchitectureViolations()).toEqual([]);
  });

  it.each([
    ["import { value } from './value.js';", './value.js'],
    ["import type { Value } from './value.js';", './value.js'],
    ["export { value } from './value.js';", './value.js'],
    ["export type { Value } from './value.js';", './value.js'],
    ["const value = import('./value.js');", './value.js'],
  ])('%s を依存として解析する', (source, expected) => {
    const sourceFile = ts.createSourceFile(
      'fixture.ts',
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    expect(
      collectModuleReferences(sourceFile).map(({ specifier }) => specifier),
    ).toEqual([expected]);
  });

  it('解析不能な動的importを許可しない', () => {
    const sourceFile = ts.createSourceFile(
      'fixture.ts',
      'const value = import(target);',
      ts.ScriptTarget.Latest,
      true,
    );

    expect(collectModuleReferences(sourceFile)).toEqual([
      {
        specifier: '<non-literal-dynamic-import>',
        line: 1,
        analyzable: false,
      },
    ]);
  });

  it.each([
    'unapproved-context/domain/importless.ts',
    'group-management/unknown/importless.ts',
  ])('importを持たない未分類Production Module %s を拒否する', (path) => {
    expect(validateProductionModuleLocation(fixturePath(path))).not.toBeNull();
  });

  it.each([
    [
      '型importのLayer逆転',
      "import type { Value } from '../application/value.js';",
      'group-management/domain/a.ts',
      'group-management/application/value.ts',
    ],
    [
      '再exportのContext横断',
      "export { value } from '../../settlement/domain/value.js';",
      'group-management/domain/a.ts',
      'settlement/domain/value.ts',
    ],
    [
      '動的importのFramework依存',
      "const value = import('hono');",
      'group-management/domain/a.ts',
      undefined,
    ],
  ])('%s を違反として検出する', (_name, source, sourcePath, targetPath) => {
    const sourceFile = ts.createSourceFile(
      'fixture.ts',
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    const [reference] = collectModuleReferences(sourceFile);

    expect(reference).toBeDefined();
    expect(
      validateDependency(
        fixturePath(sourcePath),
        reference?.specifier ?? '',
        targetPath === undefined ? undefined : fixturePath(targetPath),
      ),
    ).not.toBeNull();
  });

  it.each([
    ['group-management/domain/a.ts', './b.js', 'group-management/domain/b.ts'],
    [
      'group-management/domain/a.ts',
      '../../shared/domain/b.js',
      'shared/domain/b.ts',
    ],
    [
      'group-management/application/a.ts',
      '../domain/b.js',
      'group-management/domain/b.ts',
    ],
    [
      'group-management/presentation/a.ts',
      '../application/b.js',
      'group-management/application/b.ts',
    ],
    [
      'group-management/infrastructure/a.ts',
      '../application/b.js',
      'group-management/application/b.ts',
    ],
    [
      'app.ts',
      './group-management/domain/a.js',
      'group-management/domain/a.ts',
    ],
  ])('%s から許可された依存先へ参照できる', (source, specifier, target) => {
    expect(
      validateDependency(fixturePath(source), specifier, fixturePath(target)),
    ).toBeNull();
  });

  it.each([
    [
      'group-management/domain/a.ts',
      '../application/b.js',
      'group-management/application/b.ts',
    ],
    [
      'group-management/domain/a.ts',
      '../../settlement/domain/b.js',
      'settlement/domain/b.ts',
    ],
    ['group-management/domain/a.ts', 'hono', undefined],
    ['group-management/application/a.ts', 'graphql-yoga', undefined],
    ['unapproved-context/domain/a.ts', 'hono', undefined],
    [
      'group-management/presentation/a.ts',
      '../domain/b.js',
      'group-management/domain/b.ts',
    ],
    [
      'group-management/application/a.ts',
      './b.spec.js',
      'group-management/application/b.spec.ts',
    ],
    [
      'group-management/infrastructure/a.ts',
      '../../shared/domain/b.js',
      'shared/domain/b.ts',
    ],
    [
      'group-management/domain/a.ts',
      './b.test.js',
      'group-management/domain/b.test.ts',
    ],
    ['group-management/domain/a.ts', './missing.js', undefined],
  ])('%s から禁止された依存先を検出する', (source, specifier, target) => {
    expect(
      validateDependency(
        fixturePath(source),
        specifier,
        target === undefined ? undefined : fixturePath(target),
      ),
    ).not.toBeNull();
  });

  it.each([
    ['group-management/application/a.ts', 'shared/application/digest.ts'],
    [
      'group-management/infrastructure/a.ts',
      'shared/infrastructure/protected-record/index.ts',
    ],
    ['group-management/infrastructure/a.ts', 'shared/application/digest.ts'],
    [
      'shared/infrastructure/protected-record/codec.ts',
      'shared/application/digest.ts',
    ],
    [
      'shared/infrastructure/protected-record/codec.ts',
      'shared/infrastructure/protected-record/aad.ts',
    ],
    ['shared/application/digest.ts', 'shared/application/types.ts'],
    ['app.ts', 'shared/infrastructure/protected-record/index.ts'],
  ])('%s から共有基盤への許可依存を保つ', (source, target) => {
    expect(
      validateDependency(
        fixturePath(source),
        './local.js',
        fixturePath(target),
      ),
    ).toBeNull();
  });

  it.each([
    ['group-management/domain/a.ts', 'shared/application/digest.ts'],
    [
      'group-management/domain/a.ts',
      'shared/infrastructure/protected-record/index.ts',
    ],
    ['group-management/presentation/a.ts', 'shared/application/digest.ts'],
    [
      'group-management/presentation/a.ts',
      'shared/infrastructure/protected-record/index.ts',
    ],
    [
      'group-management/application/a.ts',
      'shared/infrastructure/protected-record/index.ts',
    ],
    [
      'shared/application/a.ts',
      'shared/infrastructure/protected-record/index.ts',
    ],
    ['shared/application/a.ts', 'group-management/domain/b.ts'],
    ['shared/application/a.ts', 'group-management/application/b.ts'],
    ['shared/application/a.ts', 'group-management/infrastructure/b.ts'],
    ['shared/application/a.ts', 'shared/domain/b.ts'],
    ['shared/application/a.ts', 'presentation/graphql/b.ts'],
    [
      'shared/infrastructure/protected-record/a.ts',
      'group-management/domain/b.ts',
    ],
    [
      'shared/infrastructure/protected-record/a.ts',
      'group-management/application/b.ts',
    ],
    [
      'shared/infrastructure/protected-record/a.ts',
      'group-management/infrastructure/b.ts',
    ],
    ['shared/infrastructure/protected-record/a.ts', 'shared/domain/b.ts'],
    [
      'shared/infrastructure/protected-record/a.ts',
      'presentation/graphql/b.ts',
    ],
    [
      'shared/infrastructure/protected-record/a.ts',
      'shared/infrastructure/protected-record/b.spec.ts',
    ],
  ])('%s から共有基盤の責務を逆転する依存を拒否する', (source, target) => {
    expect(
      validateDependency(
        fixturePath(source),
        './local.js',
        fixturePath(target),
      ),
    ).not.toBeNull();
  });

  it('Google検証Adapterの正確なPathでSDK本体を使用できる', () => {
    expect(
      validateDependency(
        fixturePath(
          'shared/infrastructure/authentication/google-id-token-verifier.ts',
        ),
        'google-auth-library',
      ),
    ).toBeNull();
  });

  it.each([
    'app.ts',
    'main.ts',
    'shared/domain/a.ts',
    'shared/application/a.ts',
    'shared/infrastructure/protected-record/a.ts',
    'shared/infrastructure/authentication/other.ts',
    'presentation/graphql/a.ts',
    'group-management/domain/a.ts',
    'group-management/application/a.ts',
    'group-management/presentation/a.ts',
    'group-management/infrastructure/a.ts',
    'expense-recording/infrastructure/a.ts',
    'settlement/infrastructure/a.ts',
    'shared/infrastructure/authentication/google-id-token-verifier.ts',
  ])('%sからGoogle SDKの未許可参照を拒否する', (source) => {
    for (const specifier of [
      'google-auth-library',
      'google-auth-library/build/src/auth/oauth2client',
    ]) {
      if (
        source.endsWith('/google-id-token-verifier.ts') &&
        specifier === 'google-auth-library'
      )
        continue;
      expect(validateDependency(fixturePath(source), specifier)).not.toBeNull();
    }
  });

  it('共有暗号InfrastructureでNode標準暗号を使用できる', () => {
    expect(
      validateDependency(
        fixturePath('shared/infrastructure/protected-record/codec.ts'),
        'node:crypto',
      ),
    ).toBeNull();
  });

  it('認証PostgreSQL Adapterだけが共有基盤からpgを参照できる', () => {
    expect(
      validateDependency(
        fixturePath(
          'shared/infrastructure/authentication/postgres/transaction.ts',
        ),
        'pg',
      ),
    ).toBeNull();
    for (const source of [
      'shared/application/authentication/authentication-transaction-scope.ts',
      'shared/infrastructure/authentication/authentication-record-codec.ts',
      'shared/infrastructure/authentication/google-id-token-verifier.ts',
      'shared/infrastructure/other/postgres/transaction.ts',
    ]) {
      expect(validateDependency(fixturePath(source), 'pg')).not.toBeNull();
    }
    expect(
      validateDependency(
        fixturePath(
          'shared/infrastructure/authentication/postgres/transaction.ts',
        ),
        'pg/lib/client',
      ),
    ).not.toBeNull();
  });

  it.each(['authentication-record-codec.ts', 'authentication-digests.ts'])(
    '認証暗号Adapter %s はNode標準暗号だけを参照できる',
    (name) => {
      const source = fixturePath(
        `shared/infrastructure/authentication/${name}`,
      );
      expect(validateDependency(source, 'node:crypto')).toBeNull();
      expect(validateDependency(source, 'hono')).not.toBeNull();
      expect(validateDependency(source, 'google-auth-library')).not.toBeNull();
    },
  );

  it.each([
    'authentication-record-protection.ts',
    'authentication-crypto-keys.ts',
    'authentication-digest-ports.ts',
  ])('認証Application Port %s を暗号実装から分離する', (name) => {
    const source = fixturePath(`shared/application/authentication/${name}`);
    expect(validateDependency(source, 'node:crypto')).not.toBeNull();
    expect(
      validateDependency(
        source,
        '../../infrastructure/authentication/authentication-record-codec.js',
        fixturePath(
          'shared/infrastructure/authentication/authentication-record-codec.ts',
        ),
      ),
    ).not.toBeNull();
  });

  it('認証Production Adapterから合成Providerへの依存を拒否する', () => {
    expect(
      validateDependency(
        fixturePath(
          'shared/infrastructure/authentication/authentication-record-codec.ts',
        ),
        './test/authentication-crypto-fixtures.js',
        fixturePath(
          'shared/infrastructure/authentication/test/authentication-crypto-fixtures.ts',
        ),
      ),
    ).not.toBeNull();
  });

  it.each([
    ['shared/application/digest.ts', 'node:crypto'],
    ['shared/application/digest.ts', 'hono'],
    ['shared/infrastructure/protected-record/codec.ts', 'hono'],
    ['group-management/application/a.ts', '@kakei/protected-record'],
  ])('%s の未承認外部依存 %s を拒否する', (source, specifier) => {
    expect(validateDependency(fixturePath(source), specifier)).not.toBeNull();
  });

  it.each([
    "import type { Value } from '../../shared/infrastructure/protected-record/index.js';",
    "export { value } from '../../shared/infrastructure/protected-record/index.js';",
    "const value = import('../../shared/infrastructure/protected-record/index.js');",
  ])('Applicationから暗号Infrastructureへの%sを拒否する', (source) => {
    const sourceFile = ts.createSourceFile(
      'fixture.ts',
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    const [reference] = collectModuleReferences(sourceFile);
    expect(
      validateDependency(
        fixturePath('group-management/application/a.ts'),
        reference?.specifier ?? '',
        fixturePath('shared/infrastructure/protected-record/index.ts'),
      ),
    ).not.toBeNull();
  });
  it('認証HTTPだけが認証Applicationへ依存でき、Infrastructure/業務へは逆流しない', () => {
    const http = fixturePath(
      'presentation/http/authentication/authentication-http.ts',
    );
    expect(
      validateDependency(
        http,
        './local.js',
        fixturePath(
          'shared/application/authentication/authentication-http-ports.ts',
        ),
      ),
    ).toBeNull();
    for (const target of [
      'shared/infrastructure/authentication/authentication-http-security.ts',
      'group-management/application/group-command-service.ts',
      'shared/application/purpose-separated-digest.ts',
    ])
      expect(
        validateDependency(http, './local.js', fixturePath(target)),
      ).not.toBeNull();
    expect(validateDependency(http, 'node:crypto')).not.toBeNull();
    expect(
      validateDependency(
        fixturePath('presentation/graphql/resolvers.ts'),
        './local.js',
        http,
      ),
    ).not.toBeNull();
  });
  it('共通GraphQLは認証Applicationだけに依存し、Context Presentationは共通の認証型・専用leaseの入口の型・公開Errorだけを使う', () => {
    const endpoint = fixturePath('presentation/graphql/graphql-entry.ts');
    for (const target of [
      'shared/application/authentication/google-authentication-service.ts',
      'shared/application/authentication/authentication-http-ports.ts',
    ])
      expect(
        validateDependency(endpoint, './local.js', fixturePath(target)),
      ).toBeNull();
    for (const target of [
      'shared/infrastructure/authentication/authentication-http-security.ts',
      'shared/application/purpose-separated-digest.ts',
      'presentation/http/authentication/authentication-http-input.ts',
      'group-management/application/group-command-service.ts',
    ])
      expect(
        validateDependency(endpoint, './local.js', fixturePath(target)),
      ).not.toBeNull();

    const resolver = fixturePath(
      'group-management/presentation/graphql/resolvers.ts',
    );
    for (const target of [
      'presentation/graphql/authenticated-operation.ts',
      // 専用leaseの入口の型（ADR recipient-invitation-public-contract §13、#337）。
      'presentation/graphql/session-bound-operation.ts',
      'presentation/graphql/public-graphql-error.ts',
      'presentation/graphql/generated/resolvers.ts',
    ])
      expect(
        validateDependency(resolver, './local.js', fixturePath(target)),
      ).toBeNull();
    for (const target of [
      'presentation/graphql/graphql-entry.ts',
      // #335の招待コードResolverは共有認証の実装なので、Context Presentationから参照しない。
      'presentation/graphql/recipient-code-resolvers.ts',
      'shared/application/authentication/google-authentication-service.ts',
      'shared/application/authentication/authentication-ports.ts',
      // handleの型・中身は共有認証が所有し、Context Presentationは直接参照しない（ADR §1）。
      'shared/application/authentication/session-credential.ts',
      'shared/application/authentication/recipient-code-input.ts',
      'presentation/http/authentication/authentication-http.ts',
    ])
      expect(
        validateDependency(resolver, './local.js', fixturePath(target)),
      ).not.toBeNull();
  });
  it('開発入口は実Adapterを組めるがProductionとTest-only Providerの境界を守る', () => {
    const dev = fixturePath('../dev/authentication-development-runtime.ts');
    expect(
      validateDependency(
        dev,
        './local.js',
        fixturePath(
          'shared/infrastructure/authentication/postgres/postgres-authentication-store.ts',
        ),
      ),
    ).toBeNull();
    expect(
      validateDependency(
        dev,
        './local.js',
        fixturePath(
          'shared/infrastructure/authentication/test/authentication-crypto-fixtures.ts',
        ),
      ),
    ).not.toBeNull();
    for (const source of [
      'app.ts',
      'main.ts',
      'shared/infrastructure/authentication/authentication-record-codec.ts',
    ])
      expect(
        validateDependency(fixturePath(source), '../dev/local.js', dev),
      ).not.toBeNull();
  });
  it('開発用Group鍵はdevだけに置き、Production入口から到達させずTest-only fixtureを参照させない', () => {
    const groupKeys = fixturePath(
      '../dev/group-management-development-keys.ts',
    );
    expect(
      validateDependency(
        groupKeys,
        './local.js',
        fixturePath(
          'group-management/infrastructure/postgres/group-repository.ts',
        ),
      ),
    ).toBeNull();
    expect(
      validateDependency(
        groupKeys,
        './local.js',
        fixturePath('../test/support/recipient-invitation-fixture.ts'),
      ),
    ).not.toBeNull();
    for (const source of [
      'app.ts',
      'main.ts',
      'recipient-invitation-runtime.ts',
      'group-management/infrastructure/postgres/group-repository.ts',
    ])
      expect(
        validateDependency(fixturePath(source), '../dev/local.js', groupKeys),
      ).not.toBeNull();
    const production = reachableModules(
      ['app.ts', 'main.ts', 'recipient-invitation-runtime.ts'].map(fixturePath),
    );
    // 探索が入口の外へ届かなければ、次の検査は何も証明しない。
    expect(
      production.has(
        fixturePath(
          'group-management/application/use-cases/registered-recipient-invitation-service.ts',
        ),
      ),
    ).toBe(true);
    expect(production.has(groupKeys)).toBe(false);
  });
  it('業務Pool・Group Management・招待・支出の開発組立と支出の開発用鍵はdevだけに置き、Production入口から到達させない（#314、#338、#389）', () => {
    const modules = [
      '../dev/development-business-pool.ts',
      '../dev/group-management-development-composition.ts',
      '../dev/recipient-invitation-development-composition.ts',
      '../dev/development-record-keys.ts',
      '../dev/expense-recording-development-keys.ts',
      '../dev/expense-recording-development-composition.ts',
    ].map(fixturePath);
    for (const target of modules) {
      for (const source of [
        'app.ts',
        'main.ts',
        'recipient-invitation-runtime.ts',
        'presentation/graphql/graphql-entry.ts',
      ])
        expect(
          validateDependency(fixturePath(source), '../dev/local.js', target),
        ).not.toBeNull();
      expect(
        validateDependency(
          target,
          './local.js',
          fixturePath('../test/support/recipient-invitation-fixture.ts'),
        ),
      ).not.toBeNull();
    }
    const production = reachableModules(
      ['app.ts', 'main.ts', 'recipient-invitation-runtime.ts'].map(fixturePath),
    );
    expect(production.has(fixturePath('app.ts'))).toBe(true);
    for (const target of modules) expect(production.has(target)).toBe(false);
  });
  it('通常認証Storeのコード用途併存optionを指定するのはdevの開発Runtimeだけにする（#338）', () => {
    const store = fixturePath(
      'shared/infrastructure/authentication/postgres/postgres-authentication-store.ts',
    );
    const keyState = fixturePath(
      'shared/infrastructure/authentication/postgres/authentication-key-state.ts',
    );
    const sources = [
      ...listTypeScriptFiles(sourceRoot),
      ...listTypeScriptFiles(fixturePath('../dev')),
    ].filter((path) => !isTestModulePath(relativeToSource(path)));
    const assigning: string[] = [];
    const readers: string[] = [];
    for (const path of sources) {
      const sourceFile = ts.createSourceFile(
        path,
        readFileSync(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node): void => {
        // 値を渡す箇所（通常・省略記法）を数える。型の宣言は値を渡さない。
        if (
          (ts.isPropertyAssignment(node) ||
            ts.isShorthandPropertyAssignment(node)) &&
          node.name.getText(sourceFile) === 'recipientCodePurposes'
        )
          assigning.push(relativeToSource(path));
        if (
          ts.isIdentifier(node) &&
          node.text === 'readAuthenticationKeyStateCoexistingWithRecipientCodes'
        )
          readers.push(relativeToSource(path));
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
    expect(assigning).toEqual([
      relativeToSource(
        fixturePath('../dev/authentication-development-runtime.ts'),
      ),
    ]);
    expect([...new Set(readers)].sort()).toEqual(
      [relativeToSource(keyState), relativeToSource(store)].sort(),
    );
  });
  it('開発入口からは認証・招待コードのRestoreへ到達しない（#278 副論点A、#338）', () => {
    const developmentEntries = ['../dev/main.ts', '../dev/migrate.ts'].map(
      fixturePath,
    );
    const reached = reachableModules(developmentEntries);
    // 探索が開発Runtimeの外へ届かなければ、次の検査は何も証明しない。
    expect(
      reached.has(
        fixturePath(
          'shared/infrastructure/authentication/postgres/postgres-recipient-code-leases.ts',
        ),
      ),
    ).toBe(true);
    for (const restore of [
      'shared/application/authentication/authentication-restore-service.ts',
      'shared/application/authentication/authentication-restore-control.ts',
      'shared/application/authentication/recipient-code-restore-discard.ts',
      'shared/infrastructure/authentication/postgres/postgres-authentication-restore.ts',
      'shared/infrastructure/authentication/postgres/postgres-recipient-code-restore.ts',
      'shared/infrastructure/authentication/postgres/authentication-restore-publication.ts',
    ])
      expect(reached.has(fixturePath(restore))).toBe(false);
  });
  it('IPの標準解析はHTTP共有Rate Adapterの正確なPathだけで許可する', () => {
    expect(
      validateDependency(
        fixturePath(
          'shared/infrastructure/authentication/postgres/postgres-authentication-http-rate.ts',
        ),
        'node:net',
      ),
    ).toBeNull();
    expect(
      validateDependency(
        fixturePath(
          'shared/infrastructure/authentication/authentication-record-codec.ts',
        ),
        'node:net',
      ),
    ).not.toBeNull();
  });
});
