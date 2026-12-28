import { test as base } from './reportingFixture.js';
import type { Page } from '@playwright/test';
import { injectRoleAuth } from './roleAuth.js';

async function injectSessionStorage(page: Page) {
  await injectRoleAuth(page, 'approver');
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await injectSessionStorage(page);
    await use(page);
  },
});

export { expect } from '@playwright/test';