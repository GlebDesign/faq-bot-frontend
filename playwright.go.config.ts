import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './integration/tests',
  timeout: 60000,
  workers: 1,
  fullyParallel: false,
  outputDir: 'test-results/go',
  reporter: [['list'], ['json', { outputFile: 'test-results/go-report.json' }]],
  use: {
    baseURL: 'http://127.0.0.1:5178',
    channel: 'chrome',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node integration/go-stack.mjs',
    stdout: 'pipe',
    url: 'http://127.0.0.1:5178',
    timeout: 300000,
    reuseExistingServer: false,
    env: {
      GO_INTEGRATION_EPHEMERAL: '1',
      GO_FRONTEND_PORT: '5178',
      GO_API_PORT: '8082',
      GO_POSTGRES_PORT: '55434',
      GO_AUTH_PORT: '8092',
    },
  },
});
