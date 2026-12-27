import { defineConfig, devices } from '@playwright/test'

const PORT = 4173

/** The tests run against the finished build, because that is where the security policy applies. */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 4,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'en-GB',
    timezoneId: 'Europe/Oslo',
    trace: 'retain-on-failure',
  },
  globalSetup: './e2e/buildPregnancy.ts',
  webServer: {
    command: `pnpm exec vite build && pnpm exec vite preview --port ${PORT} --strictPort`,
    port: PORT,
    reuseExistingServer: false,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Pixel 7'] } },
    // WebKit on Windows needs about 15 ms for each database row, far more than on an iPhone.
    { name: 'webkit', use: { ...devices['iPhone 14'] }, timeout: 240_000, expect: { timeout: 45_000 } },
  ],
})
