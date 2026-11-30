import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const read = (path) => readFileSync(path, 'utf8');
const json = (path) => JSON.parse(read(path));
const scripts = json('package.json').scripts;
test('core TypeScript dependencies point inward', () => {
  const layerOf = (path) => {
    if (path.startsWith('frontend/src/')) return 'frontend';
    if (path.startsWith('packages/contract/src/')) return 'contract';
    return /^backend\/src\/([^/]+)\//.exec(path)?.[1];
  };
  const inside = {
    domain: ['domain', 'contract'],
    application: ['application', 'domain', 'contract'],
  };
  for (const workspace of ['backend', 'frontend', 'packages/contract']) {
    const project = ts.parseJsonConfigFileContent(
      json(workspace + '/tsconfig.json'),
      ts.sys,
      resolve(workspace),
    );
    const program = ts.createProgram(project.fileNames, project.options);
    for (const source of program.getSourceFiles()) {
      const path = relative(process.cwd(), source.fileName);
      const layer = layerOf(path);
      if (!['domain', 'application', 'presentation', 'frontend', 'contract'].includes(layer))
        continue;
      const check = (specifier) => {
        if (
          layer === 'application' &&
          (specifier.startsWith('node:') ||
            (specifier === 'typescript' &&
              path === 'backend/src/application/generation-context.ts'))
        )
          return;
        if (specifier === '@tscoverage/contract' && layer !== 'contract') return;
        const resolved = ts.resolveModuleName(
          specifier,
          source.fileName,
          project.options,
          ts.sys,
        ).resolvedModule;
        const target = resolved && layerOf(relative(process.cwd(), resolved.resolvedFileName));
        if (inside[layer] || layer === 'contract') {
          assert.ok(
            (inside[layer] ?? ['contract']).includes(target),
            path + ' imports ' + specifier,
          );
        }
        if (layer === 'presentation') {
          assert.notEqual(target, 'infrastructure', path + ' imports ' + specifier);
        }
        if (layer === 'frontend') {
          assert.ok(
            !target || ['frontend', 'contract'].includes(target),
            path + ' imports ' + specifier,
          );
        }
      };
      function visit(node) {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
          check(node.moduleSpecifier.text);
        if (ts.isExternalModuleReference(node)) check(node.expression.text);
        if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
          check(node.argument.literal.text);
        if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
        ) {
          assert.ok(
            ts.isStringLiteral(node.arguments[0]),
            path + ' has an unresolved dynamic dependency',
          );
          check(node.arguments[0].text);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
});
test('both workspaces build with strict TypeScript and the declared runtime', () => {
  for (const ws of ['backend', 'frontend']) {
    const config = ts.parseJsonConfigFileContent(json(ws + '/tsconfig.json'), ts.sys, resolve(ws));
    assert.ok(config.options.strict);
    assert.equal(config.errors.length, 0);
  }
  assert.ok(process.versions.node.split('.').map(Number)[0] >= 22);
  assert.ok(json('backend/package.json').dependencies['@nestjs/core']);
  assert.ok(json('frontend/package.json').dependencies.react);
  for (const path of [
    'backend/dist/src/server.js',
    'backend/dist/src/worker.js',
    'frontend/dist/index.html',
  ])
    assert.ok(existsSync(path), path);
});
test('documented launch commands, assets and sample settings resolve in a clean checkout', () => {
  const readme = read('README.md');
  const commands = [...readme.matchAll(/npm run ([\w:-]+)(?: (?:--workspace|-w) ([@\w/-]+))?/g)];
  assert.ok(commands.length > 0);
  for (const [, name, workspace] of commands) {
    const available = workspace
      ? json(workspace.replace(/^@tscoverage\//, '') + '/package.json').scripts
      : scripts;
    assert.ok(available[name], 'Missing npm command ' + name);
  }
  for (const name of ['setup', 'start', 'api', 'worker', 'test', 'build']) assert.ok(scripts[name]);
  const settings = read('.env.example');
  const assignments = [...settings.matchAll(/^(# *)?([A-Z][A-Z0-9_]*)[ \t]*=(.*)$/gm)];
  const configured = new Map(assignments.map(([, , key, value]) => [key, value.trim()]));
  assert.ok(
    assignments.every(([, comment]) => comment),
    'Example settings must be commented',
  );
  assert.equal(configured.size, assignments.length, 'Example settings must not be repeated');
  for (const name of ['AI_PROVIDER', 'PORT', 'DATA_DIR', 'GITHUB_WEBHOOK_SECRET'])
    assert.ok(configured.has(name), 'Missing example setting ' + name);
  assert.equal(configured.get('GITHUB_WEBHOOK_SECRET'), '');
  const index = read('frontend/dist/index.html');
  for (const asset of index.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g))
    assert.ok(existsSync(join('frontend/dist', asset[1])));
  assert.ok(readdirSync('frontend/dist/assets').some((p) => p.endsWith('.js')));
});
test('the operator materials disclose development AI, fixture mode and credential use', () => {
  const text = read('README.md');
  assert.match(text, /AI assisted/i);
  assert.match(text, /deterministic/i);
  assert.match(text, /credential|provider key/i);
});
