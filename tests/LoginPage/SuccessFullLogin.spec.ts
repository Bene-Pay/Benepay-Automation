import { test, expect } from '../utils/reportingFixture.js';
import { loginAsRole } from '../utils/roleAuth.js';


test("SuccesfullLogin", async ({ page }) => {

  await loginAsRole(page, 'admin');
  await expect(page.getByText('EPIC', { exact: true }).first()).toBeVisible();


});



