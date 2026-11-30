// Resolve configuration and instrumentation rules inside the target's offline container.
const { runChild } = require('./child.cjs');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join } = require('node:path');

const defaults = [
  '**/*.{ts,tsx}',
  '!**/*.{test,spec,d,generated}.{ts,tsx}',
  '!**/{node_modules,dist,build,coverage,generated,__tests__,__mocks__,test,tests,.next}/**',
  '!**/*.config.{ts,tsx}',
];

class JestConfigError extends Error {}

async function loadJestConfig(jest, timeout) {
  try {
    const output = await runChild(
      process.execPath,
      [jest, '--showConfig', '--ci', '--coverage', '--coverageProvider=babel'],
      { timeout, captureStdout: true },
    );
    const config = JSON.parse(output);
    if (!Array.isArray(config.configs) || !Array.isArray(config.globalConfig?.collectCoverageFrom))
      throw Error('Invalid Jest configuration report');
    return config;
  } catch (error) {
    if (error.code === 'CHILD_KILLED') throw error;
    throw new JestConfigError(error.message, { cause: error });
  }
}

async function coverageScope(root, jest, paths, timeout) {
  const { configs, globalConfig } = await loadJestConfig(jest, timeout);
  const configured = globalConfig.collectCoverageFrom;
  const patterns = configured.length ? configured : defaults;
  // Resolve through Jest so nested dependency installs use its own matcher and parser.
  const coreRequire = createRequire(createRequire(jest).resolve('@jest/core'));
  const transformPath = coreRequire.resolve('@jest/transform');
  const { shouldInstrument } = coreRequire(transformPath);
  const babelRequire = createRequire(createRequire(transformPath).resolve('@babel/core'));
  const options = { collectCoverage: true, collectCoverageFrom: patterns };
  const ignored = new Map();
  for (const path of paths.filter((p) => /\.tsx?$/.test(p))) {
    const absolute = join(root, path);
    if (!configs.some((config) => shouldInstrument(absolute, options, config))) {
      ignored.set(path, 'Jest coverage rules');
      continue;
    }
    const source = readFileSync(absolute, 'utf8');
    if (!/istanbul\s+ignore\s+file\b/.test(source)) continue;
    // Match comment tokens only. A string containing the directive is ordinary source code.
    const { parse } = babelRequire('@babel/parser');
    const { comments } = parse(source, {
      sourceType: 'unambiguous',
      errorRecovery: true,
      plugins: ['typescript', 'decorators-legacy', ...(path.endsWith('.tsx') ? ['jsx'] : [])],
    });
    if (comments.some((comment) => /^\s*istanbul\s+ignore\s+file(?=\W|$)/.test(comment.value))) {
      ignored.set(path, 'istanbul ignore file');
    }
  }
  return {
    configs,
    ignored,
    globalConfig,
    args: configured.length ? [] : defaults.map((p) => '--collectCoverageFrom=' + p),
  };
}

module.exports = { coverageScope, JestConfigError };
