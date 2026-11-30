import { defineConfig, globalIgnores } from 'eslint/config';
import javascript from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const applicationSources = [
  'backend/src/**/*.ts',
  'frontend/src/**/*.{ts,tsx}',
  'packages/contract/src/**/*.ts',
];

const complexityRules = {
  complexity: ['warn', 20],
  'max-lines-per-function': ['warn', { max: 120, skipBlankLines: true, skipComments: true }],
  'max-params': ['warn', 5],
  'max-depth': ['warn', 3],
};

const restrictedImports = (...patterns) => ['error', { patterns }];

export default defineConfig([
  globalIgnores(['**/dist/**', '**/coverage/**', 'data/**']),
  {
    files: ['{backend,frontend,packages}/**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: applicationSources,
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    files: [...applicationSources, 'sandbox/**/*.cjs'],
    rules: process.env.TSCOVERAGE_COMPLEXITY_AUDIT === '1' ? complexityRules : {},
  },
  {
    files: ['backend/test/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] },
          ],
        },
      ],
    },
  },
  {
    files: ['{scripts,sandbox,frontend/test}/**/*.{cjs,mjs}', 'eslint.config.mjs'],
    extends: [javascript.configs.recommended],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-duplicate-imports': 'error',
    },
  },
  {
    files: ['backend/src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        '../application/**',
        '../infrastructure/**',
        '../presentation/**',
        '@nestjs/**',
        'node:*',
      ),
    },
  },
  {
    files: ['backend/src/application/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports(
        '../infrastructure/**',
        '../presentation/**',
        '@nestjs/**',
      ),
    },
  },
  {
    files: ['backend/src/presentation/**/*.ts'],
    rules: { 'no-restricted-imports': restrictedImports('**/infrastructure/**') },
  },
  {
    files: ['frontend/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-restricted-imports': restrictedImports(
        '**/backend/**',
        '@tscoverage/backend',
        '@tscoverage/backend/**',
      ),
    },
  },
]);
