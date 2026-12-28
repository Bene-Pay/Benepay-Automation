import {test as base, expect} from './reportingFixture.js';
import { injectRoleAuth } from './roleAuth.js';
import type { Page } from 'playwright';

async function injectSessionStorage(page: Page) {
  await injectRoleAuth(page, 'admin');
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await injectSessionStorage(page);
    await use(page);
  },
});

export { expect } from '@playwright/test';