import { test, expect } from '../utils/reportingFixture.js';
import { loginAsRole, saveRoleAuth, readRoleAuth } from '../utils/roleAuth.js';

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
