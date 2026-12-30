import { test, expect } from '../utils/reportingFixture.js';
import {
  loginAsRole,
  saveRoleAuth,
  readRoleAuth,
  validateE2EPayoutConfiguration,
} from '../utils/roleAuth.js';

test('Validate four-role E2E payout configuration', async () => {
  validateE2EPayoutConfiguration();
});

test('Generate admin auth snapshot independently', async ({ page }) => {
  await loginAsRole(page, 'admin');
  await saveRoleAuth(page, 'admin');
  expect(readRoleAuth('admin').sessionStorage).toBeTruthy();
});

test('Generate approver auth snapshot independently', async ({ page }) => {
  await loginAsRole(page, 'approver');
  await saveRoleAuth(page, 'approver');
  expect(readRoleAuth('approver').sessionStorage).toBeTruthy();
});

test('Generate approver 2 auth snapshot independently', async ({ page }) => {
  await loginAsRole(page, 'approver2');
  await saveRoleAuth(page, 'approver2');
  expect(readRoleAuth('approver2').sessionStorage).toBeTruthy();
});

test('Generate Budget Holder auth snapshot independently', async ({ page }) => {
  await loginAsRole(page, 'budgetHolder');
  await saveRoleAuth(page, 'budgetHolder');
  expect(readRoleAuth('budgetHolder').sessionStorage).toBeTruthy();
});
