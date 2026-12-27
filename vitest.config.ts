import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 30_000,
    setupFiles: ['./test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json'],
      include: ['src/**/*.ts', 'webview/**/*.ts', 'webview/**/*.tsx'],
      exclude: ['src/types.ts', 'webview/index.tsx', 'webview/dist/**', '**/*.d.ts', 'test/**', 'scripts/**'],
      thresholds: {
        lines: 80,
        functions: 75,
        branches: 70,
        statements: 80,
      },
    },
  },
});
