import { test, expect } from '@playwright/test';
import { formatFailureReason } from './excelReporter.js';
import { ApiDiagnosticsCollector, attachTestData } from './reportingMetadata.js';

test('failure reason includes locator details and excludes stack frames', () => {
  const reason = formatFailureReason(
    'Error: expect(locator).toBeVisible() failed\n' +
      'Locator: getByRole("button", { name: "Submit" })\n' +
      'Expected: visible\n' +
      'Error: element(s) not found\n' +
      '    at C:\\tests\\example.spec.ts:12:3'
  );

  expect(reason).toContain('expect(locator).toBeVisible() failed');
  expect(reason).toContain('getByRole("button", { name: "Submit" })');
  expect(reason).toContain('element(s) not found');
  expect(reason).not.toContain('at C:\\tests\\example.spec.ts');
});

test('direct API request failures are attached without exposing sensitive text', async ({}, testInfo) => {
  const diagnostics = new ApiDiagnosticsCollector(testInfo);
  await expect(diagnostics.requestDirect({
    method: 'GET',
    url: 'https://reporting.test/v1/clients/123',
    step: 'Local direct-request check',
    requestData: { clientId: 123 },
    send: async () => {
      throw new Error('Request timed out. Authorization: Bearer synthetic-secret');
    },
  })).rejects.toThrow('Request timed out');

  await diagnostics.flush();
  const attachment = testInfo.attachments.find(
    (item) => item.name === 'benepay-api-diagnostics.json'
  );
  if (!attachment?.body) throw new Error('API diagnostics attachment was not created.');

  const report = JSON.parse(attachment.body.toString('utf8'));
  expect(report.captureStatus).toBe('matching_api_requests_captured');
  expect(report.diagnostics).toHaveLength(1);
  expect(report.diagnostics[0].httpStatus).toBe('No response');
  expect(report.diagnostics[0].failureCategory).toBe('network_or_timeout');
  expect(report.diagnostics[0].applicationErrorMessage).not.toContain('synthetic-secret');
});

test('browser API capture is idempotent and marks explicitly expected negative responses', async ({ page }, testInfo) => {
  const diagnostics = new ApiDiagnosticsCollector(testInfo);
  diagnostics.expectResponse({
    method: 'POST',
    endpointIncludes: '/v1/diagnostic',
    status: 400,
    description: 'Expected local negative response',
  });
  diagnostics.watchPage(page);
  diagnostics.watchPage(page);
  await page.route('https://reporting.test/**', async (route) => {
    if (route.request().url().includes('/v1/diagnostic')) {
      await route.fulfill({
        status: 400,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message: 'Expected validation response.' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: '<html><body>Local reporting fixture</body></html>',
    });
  });

  await page.goto('https://reporting.test/');
  const status = await page.evaluate(async () => {
    const response = await fetch('/v1/diagnostic', { method: 'POST' });
    return response.status;
  });
  expect(status).toBe(400);

  await diagnostics.flush();
  const attachment = testInfo.attachments.find(
    (item) => item.name === 'benepay-api-diagnostics.json'
  );
  if (!attachment?.body) throw new Error('API diagnostics attachment was not created.');

  const report = JSON.parse(attachment.body.toString('utf8'));
  expect(report.diagnostics).toHaveLength(1);
  expect(report.diagnostics[0].httpStatus).toBe(400);
  expect(report.diagnostics[0].expectedOutcome).toBe('Expected local negative response');
});

test('test data masks generated batch references while retaining approved scope metadata', async ({}, testInfo) => {
  await attachTestData(testInfo, {
    additionalParameters: {
      batchReference: 'BATCH-12345678',
      executionScope: 'Pre-release only',
    },
  });

  const attachment = testInfo.attachments.find(
    (item) => item.name === 'benepay-test-data.json'
  );
  if (!attachment?.body) throw new Error('Test data attachment was not created.');

  const testData = JSON.parse(attachment.body.toString('utf8'));
  expect(testData.additionalParameters.batchReference).toBe('***5678');
  expect(testData.additionalParameters.executionScope).toBe('Pre-release only');
});
