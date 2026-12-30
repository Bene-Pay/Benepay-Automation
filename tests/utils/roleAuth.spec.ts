import { expect, test } from '@playwright/test';
import { completeMfaIfRequired, type AuthRole } from './roleAuth.js';

const roles: Array<[AuthRole, string]> = [
  ['admin', 'Admin'],
  ['approver', 'Approver 1'],
  ['approver2', 'Approver 2'],
  ['budgetHolder', 'Budget Holder'],
];

test('allows sign-in without an MFA secret when no challenge is presented', async ({ page }) => {
  await page.setContent('<main>Signed in</main>');
  await completeMfaIfRequired(page, 'admin', '');
});

test('requires each role MFA secret only when its MFA challenge is presented', async ({ page }) => {
  await page.setContent('<input aria-label="Code">');

  for (const [role, label] of roles) {
    await expect(completeMfaIfRequired(page, role, '')).rejects.toThrow(
      `${label} MFA challenge is active`
    );
  }
});
