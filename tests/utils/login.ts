import type { Page } from '@playwright/test';
import { AUTH_FILES, BASE_URL } from './config.js';
import { loginAsRole, saveRoleAuth } from './roleAuth.js';

export async function login(page: Page): Promise<void> {
  await loginAsRole(page, 'admin');
  await saveRoleAuth(page, 'admin');

  await page.context().clearCookies();
  await page.goto(BASE_URL);
  await page.evaluate(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  await loginAsRole(page, 'approver');
  await saveRoleAuth(page, 'approver');
  console.log('Admin and approver sessions captured in ignored auth files.');
}

export { AUTH_FILES };
