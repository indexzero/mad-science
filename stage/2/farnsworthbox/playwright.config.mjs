import { defineConfig, devices } from '@playwright/test';
import { firefoxChannel } from './scripts/browsers.mjs';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.mjs',
  fullyParallel: true,
  workers: 3,
  retries: 0,
  timeout: 30_000,
  reporter: 'list',
  use: {
    baseURL: process.env.FARNSWORTHBOX_URL || 'http://127.0.0.1:8791',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node src/server.mjs --test-fixtures',
    url: 'http://127.0.0.1:8791',
    reuseExistingServer: false,
    timeout: 15_000,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], channel: firefoxChannel } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
