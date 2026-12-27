import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Encrypting a backup is slow on purpose, and slower still when many tests run at once.
    testTimeout: 20_000,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      include: ['src/analysis/**/*.ts', 'src/data/**/*.ts', 'src/app/text/**/*.ts'],
      exclude: ['**/*.test.ts', '**/testing/**'],
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
        'src/analysis/**/*.ts': { statements: 90, branches: 85, functions: 90, lines: 90 },
      },
    },
  },
})
