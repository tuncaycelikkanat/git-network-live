import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  {
    ignores: ['out/**', 'webview/dist/**', 'node_modules/**', 'coverage/**', '.vscode-test/**', '*.vsix'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
        },
      ],
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // Read-only core engine, CLI, and MCP server must never depend on VS Code host APIs.
    files: [
      'src/findings.ts',
      'src/snapshotCollector.ts',
      'src/deepScan.ts',
      'src/cli.ts',
      'src/mcp.ts',
      'src/mcpServer.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'vscode',
              message: 'Core analysis, CLI, and MCP modules must stay independent of VS Code.',
            },
          ],
        },
      ],
    },
  },
  {
    // Webview runs in a sandboxed browser context with no Node.js or VS Code host APIs.
    files: ['webview/**/*.ts', 'webview/**/*.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'vscode', message: 'Webview cannot import vscode.' },
            { name: 'child_process', message: 'Webview cannot import Node child_process.' },
            { name: 'fs', message: 'Webview cannot import Node fs.' },
          ],
        },
      ],
    },
  },
  {
    files: ['esbuild.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
      },
    },
  },
  {
    files: ['test/e2e/**'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        require: 'readonly',
        exports: 'readonly',
        setTimeout: 'readonly',
      },
    },
    // VS Code loads the suite as a CommonJS module.
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
];
