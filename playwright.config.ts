// @ts-check
import { defineConfig, devices, type ReporterDescription } from '@playwright/test';

const reporterEntries: ReporterDescription[] = [
  ['list'],
  ['html', {
    open: 'never',
    outputFolder: process.env.PLAYWRIGHT_HTML_OUTPUT_DIR || 'playwright-report',
  }],
  ['json', {
    outputFile: process.env.PLAYWRIGHT_JSON_OUTPUT_FILE || 'test-results/results.json',
  }],
];

if (process.env.PLAYWRIGHT_DISABLE_EXCEL_REPORTER !== '1') {
  reporterEntries.push([
    './tests/utils/excelReporter.ts',
    { outputDir: process.env.PLAYWRIGHT_EXCEL_OUTPUT_DIR },
  ]);
}

export default defineConfig({
  testDir: './tests',
  testIgnore: [
    '**/IntegrationLogsPage/**',
    '**/*DatabaseDump*.spec.ts',
    '**/*DbDump*.spec.ts',
    '**/*DBDump*.spec.ts',
  ],
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: reporterEntries,
  use: {
    trace: 'on-first-retry',
    headless: true,
    // No storageState here — sessionStorage is injected via fixtures.ts
  },

  projects: [
    {
      name: 'chrome-persistent',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
      },
    },
  ],
});