import { test as base, expect } from '@playwright/test';
import { ApiDiagnosticsCollector, attachReportMetadata } from './reportingMetadata.js';

type ReportingFixtures = {
  apiDiagnostics: ApiDiagnosticsCollector;
};

export const test = base.extend<ReportingFixtures>({
  apiDiagnostics: [async ({}, use, testInfo) => {
    const diagnostics = new ApiDiagnosticsCollector(testInfo);
    await use(diagnostics);
    await diagnostics.flush();
  }, { auto: true }],

  page: async ({ page, apiDiagnostics }, use, testInfo) => {
    const testCaseId = testInfo.title.match(/\b(?:TC_[A-Z]+_\d+|[A-Z]{2,}-\d+)\b/)?.[0];
    await attachReportMetadata(testInfo, {
      testCaseId,
      module: moduleFromFile(testInfo.file),
      scenario: testInfo.title,
    });
    apiDiagnostics.setStep(`${moduleFromFile(testInfo.file)}: ${testInfo.title}`);
    apiDiagnostics.watchPage(page);
    await use(page);
  },
});

export { expect } from '@playwright/test';

function moduleFromFile(file: string): string {
  const normalized = file.replace(/\\/g, '/');
  const match = normalized.match(/(?:^|\/)tests\/([^/]+)/);
  return match?.[1] || 'Not captured';
}
