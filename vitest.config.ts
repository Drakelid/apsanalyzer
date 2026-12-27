import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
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
