import { defineConfig, devices } from '@playwright/test'

// End-to-end tests of the dashboard against the running indexer, API and Sepolia.
// Start them first (docs/RUNBOOK.md). The wallet is a mock EIP-1193 provider: see e2e/wallet.ts.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM ?? (process.platform === 'linux' ? '/usr/bin/chromium' : undefined)

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: '../../../.scratch/playwright',
  use: {
    baseURL: process.env.DASHBOARD_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 960 } } },
    { name: 'tablet', use: { ...devices['iPad (gen 7) landscape'], browserName: 'chromium' }, grep: /@tablet/ },
  ],
  webServer: process.env.DASHBOARD_URL
    ? undefined
    : { command: 'pnpm dev', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
})
