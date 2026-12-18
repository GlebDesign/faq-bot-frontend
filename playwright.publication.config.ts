import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './integration/publication-tests',
  testMatch: 'publication.spec.ts',
  timeout: 45000,
  workers: 1,
  fullyParallel: false,
  outputDir: 'test-results/publication',
  use: {
    baseURL: 'http://127.0.0.1:5174',
    channel: 'chrome',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    launchOptions: { args: ['--disable-gpu'] },
  },
  webServer: {
    command: 'npm run dev -- --port 5174 --strictPort',
    url: 'http://127.0.0.1:5174',
    reuseExistingServer: false,
    env: {
      VITE_AUTH_MODE: 'real',
      VITE_AGENTS_MODE: 'real',
      VITE_API_MODE: 'real',
      VITE_MOCK_API: 'false',
      VITE_API_URL: '/api',
    },
  },
});
