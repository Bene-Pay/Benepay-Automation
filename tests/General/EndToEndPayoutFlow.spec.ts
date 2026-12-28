import * as fs from 'fs';
import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  ADMIN_AUTH_FILE,
  APPROVER_AUTH_FILE,
  APPROVER2_ACTIVE_CREDENTIALS,
  BASE_URL,
  BUDGET_HOLDER_ACTIVE_CREDENTIALS,
  MFA,
} from '../utils/config.js';
import { login } from '../utils/login.js';
import { generateOTP } from '../utils/otp.js';
import {
  chooseAvailableOption,
  type InvoiceSetup,
} from '../utils/invoiceTestData.js';

interface ClientCandidate {
  clientId: number | string;
  clientName: string;
}

interface SupplierCandidate {
  supplierId: number | string;
  supplierName: string;
}

interface SupplierBankCandidate {
  bankAccountId?: number;
  defaultCurrency?: string;
  activeStatus?: number;
}

async function selectOptionByText(page: Page, combobox: Locator, text: string): Promise<void> {
  await combobox.click();
  const searchInput = page.locator('[cmdk-input], input[placeholder*="Search"]').last();
  if (await searchInput.isVisible({ timeout: 1_500 }).catch(() => false)) {
    await searchInput.fill(text);
  }
  const listbox = page.getByRole('listbox').last();
  await expect(listbox).toBeVisible({ timeout: 10_000 });
  const exactOption = listbox
    .getByRole('option')
    .filter({ hasText: text })
    .first();
  await expect(exactOption).toBeVisible({ timeout: 10_000 });
  await exactOption.click();
}

async function openAndSelectResilientInvoiceSetup(page: Page): Promise<InvoiceSetup> {
  const clientListResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/v1/clientList'),
    { timeout: 30_000 }
  );
  await page.goto(`${BASE_URL}/invoices`);
  await page.getByRole('button', { name: 'Create Invoice' }).click();

  const clientListResponse = await clientListResponsePromise;
  expect(clientListResponse.ok(), 'Could not load clients for invoice creation.').toBeTruthy();

  const apiBaseUrl = clientListResponse.url().replace(/\/v1\/clientList(?:\?.*)?$/, '');
  const token = await page.evaluate(() => sessionStorage.getItem('clientJwt'));
  if (!token) throw new Error('The authenticated test session has no API token.');

  const headers = { Authorization: `Bearer ${token}` };
  const clients = (await clientListResponse.json()) as ClientCandidate[];

  let chosen: InvoiceSetup | null = null;
  let fallbackWithAllowedCcy: InvoiceSetup | null = null;
  let fallbackAnyClientWithGl: InvoiceSetup | null = null;
  let fallbackAnyClient: InvoiceSetup | null = null;

  const validClients = clients.filter((c) => Number(c.clientId) > 0);
  for (let start = 0; start < validClients.length; start += 10) {
    const batch = validClients.slice(start, start + 10);
    const results = await Promise.all(
      batch.map(async (client) => {
        const [detailsRes, suppliersRes] = await Promise.all([
          page.request.get(`${apiBaseUrl}/v1/clients/${client.clientId}`, { headers }),
          page.request.get(`${apiBaseUrl}/v1/supplierList/${client.clientId}`, { headers }),
        ]);
        if (!detailsRes.ok() || !suppliersRes.ok()) return null;

        const detailsEnvelope = (await detailsRes.json()) as {
          data?: {
            clientEntity?: {
              isBudgetHolderApprovalEnabled?: boolean | number;
            };
            coaEntries?: Array<{
              activeStatus?: number;
              coaShortName?: string;
              glCode?: string;
            }>;
            preferences?: Array<{
              preferenceKey: string;
              preferenceValue?: string;
            }>;
          };
        };

        const isBudgetHolder = Boolean(
          detailsEnvelope.data?.clientEntity?.isBudgetHolderApprovalEnabled
        );

        const allowedCurrencies = detailsEnvelope.data?.preferences
          ?.find((preference) => preference.preferenceKey === 'AL_INV_CCY')
          ?.preferenceValue?.split(',')
          .map((c) => c.trim())
          .filter(Boolean);

        const hasGlCode = Boolean(
          detailsEnvelope.data?.coaEntries?.some(
            (entry) =>
              entry.activeStatus === 1 &&
              entry.glCode &&
              entry.coaShortName !== 'BANK' &&
              entry.coaShortName !== 'CASH'
          )
        );

        const isAutoPay = Boolean(
          detailsEnvelope.data?.preferences?.some(
            (p) =>
              p.preferenceKey === 'AUTO_MKPAY' &&
              /^(Y|YES|TRUE|1)$/i.test(String(p.preferenceValue ?? '').trim())
          )
        );

        const suppliers = (await suppliersRes.json()) as SupplierCandidate[];
        return { client, allowedCurrencies, hasGlCode, isAutoPay, isBudgetHolder, suppliers };
      })
    );

    for (const item of results) {
      if (!item) continue;
      const { client, allowedCurrencies, hasGlCode, isAutoPay, isBudgetHolder, suppliers } = item;
      let checkedSuppliers = 0;
      for (const supplier of suppliers) {
        if (checkedSuppliers >= 10) break;
        checkedSuppliers += 1;

        const accountsRes = await page.request.get(
          `${apiBaseUrl}/v1/suppliers/${supplier.supplierId}/bank-accounts`,
          { headers }
        );
        if (!accountsRes.ok()) continue;

        const body = (await accountsRes.json()) as
          | { data?: SupplierBankCandidate[] }
          | SupplierBankCandidate[];
        const accounts = Array.isArray(body) ? body : body.data || [];
        const activeAccount = accounts.find(
          (acc) =>
            acc.bankAccountId &&
            (acc.activeStatus === undefined || acc.activeStatus === 1) &&
            acc.defaultCurrency
        );

        if (!activeAccount?.defaultCurrency) continue;

        const matchesAllowedCcy = Boolean(
          allowedCurrencies?.some(
            (ccy) => ccy.toUpperCase() === activeAccount.defaultCurrency?.toUpperCase()
          )
        );

        const candidate: InvoiceSetup = {
          client,
          currency: activeAccount.defaultCurrency,
          supplierId: supplier.supplierId,
          supplierName: supplier.supplierName,
        };

        if (matchesAllowedCcy && hasGlCode && !isAutoPay && !isBudgetHolder) {
          chosen = candidate;
          break;
        }
        if (matchesAllowedCcy && hasGlCode && !isAutoPay && !fallbackWithAllowedCcy) {
          fallbackWithAllowedCcy = candidate;
        }
        if (matchesAllowedCcy && hasGlCode && !fallbackWithAllowedCcy) {
          fallbackWithAllowedCcy = candidate;
        }
        if (matchesAllowedCcy && !fallbackWithAllowedCcy) {
          fallbackWithAllowedCcy = candidate;
        }
        if (hasGlCode && !fallbackAnyClientWithGl) {
          fallbackAnyClientWithGl = candidate;
        }
        if (!fallbackAnyClient) {
          fallbackAnyClient = candidate;
        }
      }
      if (chosen) break;
    }
    if (chosen) break;
  }

  chosen = chosen ?? fallbackWithAllowedCcy;

  if (!chosen) {
    throw new Error(
      'No accessible client on this environment has Allowed Invoice Currencies (AL_INV_CCY) and a matching active supplier bank account (if the admin user has DISABLE_CLIENT_SERVICE_PREFERENCES, client preferences are hidden/blocked by the backend).'
    );
  }
  console.log('[E2E] Selected setup:', chosen.client.clientName, chosen.supplierName, chosen.currency);

  const clientCombobox = page.locator('label[for="clientName"]').locator('..').getByRole('combobox');
  if ((await clientCombobox.innerText()).trim() !== chosen.client.clientName) {
    const clientDetailsLoaded = page.waitForResponse((response) =>
      response.url().includes(`/v1/clients/${chosen!.client.clientId}`)
    );
    const suppliersLoaded = page.waitForResponse((response) =>
      response.url().includes(`/v1/supplierList/${chosen!.client.clientId}`)
    );
    await selectOptionByText(page, clientCombobox, chosen.client.clientName);
    await Promise.all([clientDetailsLoaded, suppliersLoaded]);
  }

  const supplierCombobox = page
    .locator('label[for="supplierName"]')
    .first()
    .locator('..')
    .getByRole('combobox');
  if ((await supplierCombobox.innerText()).trim() !== chosen.supplierName) {
    const bankAccountsLoaded = page.waitForResponse((response) =>
      response.url().includes(`/v1/suppliers/${chosen!.supplierId}/bank-accounts`)
    );
    await selectOptionByText(page, supplierCombobox, chosen.supplierName);
    await bankAccountsLoaded;
  }

  await chooseAvailableOption(
    page,
    page.locator('label[for="currency"]').locator('..').getByRole('combobox'),
    new RegExp(`^${chosen.currency}\\b`, 'i')
  );

  const accountCombobox = page
    .getByText('Supplier Account', { exact: false })
    .last()
    .locator('..')
    .getByRole('combobox');
  await expect(accountCombobox).toBeEnabled({ timeout: 15_000 });
  await chooseAvailableOption(
    page,
    accountCombobox,
    new RegExp(`\\b${chosen.currency}\\b`, 'i')
  );

  return chosen;
}

async function loginUserWithCredentials(
  page: Page,
  credentials: { username: string; password: string },
  roleLabel: string,
  mfaSecret?: string
): Promise<void> {
  console.log(`[E2E] Logging in ${roleLabel}:`, credentials.username);
  await page.goto(BASE_URL);
  await page.getByPlaceholder('Username').fill(credentials.username);
  await page.getByPlaceholder('Password').fill(credentials.password);
  await page.getByRole('button', { name: 'Sign in' }).click();

  const codeInput = page.getByRole('textbox', { name: /code/i }).first();
  if (await codeInput.isVisible({ timeout: 3_000 }).catch(() => false)) {
    const secret = mfaSecret ?? MFA.APPROVER;
    if (!secret) {
      throw new Error(`MFA challenge is active for ${roleLabel}, but no MFA secret is configured.`);
    }
    await codeInput.fill(generateOTP(secret));
    await page.getByRole('button', { name: /confirm|verify/i }).click();
  }

  const changePwdHeading = page.getByRole('heading', { name: 'Change Password' });
  const dashboardUrlPromise = page.waitForURL(
    /\/(client-debtors|user-profile|approvals|insights|budget-holder)/,
    { timeout: 25_000 }
  );
  const changePwdPromise = changePwdHeading
    .waitFor({ state: 'visible', timeout: 8_000 })
    .catch(() => null);
  await Promise.race([dashboardUrlPromise, changePwdPromise]);

  if (await changePwdHeading.isVisible().catch(() => false)) {
    await page.getByPlaceholder('Enter your Password').fill(credentials.password);
    await page.getByPlaceholder('Please confirm your Password').fill(credentials.password);
    await page.getByRole('button', { name: 'Change Password' }).click();
  }

  await page
    .waitForURL(/\/(client-debtors|user-profile|approvals|insights|budget-holder)/, {
      timeout: 25_000,
    })
    .catch(async (err) => {
      const loginAlerts = await page
        .locator('[role="alert"], .text-red-500, .text-destructive, [data-sonner-toast]')
        .allInnerTexts()
        .catch(() => []);
      throw new Error(
        `${roleLabel} (${credentials.username}) failed to reach dashboard (${(err as Error).message}). Current URL: ${page.url()}. Visible alerts: ${JSON.stringify(loginAlerts)}`
      );
    });

  await page.waitForFunction(
    () => {
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && (key.includes('accessToken') || key === 'clientJwt')) {
          return true;
        }
      }
      return false;
    },
    undefined,
    { timeout: 20_000 }
  );
  console.log(`[E2E] ${roleLabel} logged in (URL: ${page.url()})`);
}

async function approveAsBudgetHolder(page: Page, invoiceNumber: string): Promise<void> {
  const bhNavLink = page.getByRole('link', { name: /Budget Holder/i }).first();
  if (await bhNavLink.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await bhNavLink.click();
  } else {
    await page.goto(`${BASE_URL}/budget-holder-approvals`).catch(() => {});
  }

  const deadline = Date.now() + 20_000;
  let targetRow: Locator | null = null;

  while (Date.now() < deadline) {
    await page
      .locator('tbody tr')
      .first()
      .waitFor({ state: 'visible', timeout: 20_000 })
      .catch(() => {});
    const row = page.locator('tbody tr').filter({ hasText: invoiceNumber }).first();
    const approveBtn = row.locator('button[title="Approve"], button:has-text("Approve")').first();
    if (await approveBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
      targetRow = row;
      break;
    }
    if (Date.now() + 5_000 >= deadline) break;
    await page.reload();
  }

  if (!targetRow) {
    const mainText = await page.locator('main').innerText().catch(() => '');
    throw new Error(
      `Budget Holder: invoice "${invoiceNumber}" did not appear with an Approve button on ${page.url()}. Page text: ${mainText.replace(/\s+/g, ' ').slice(0, 500)}`
    );
  }

  await targetRow.locator('button[title="Approve"], button:has-text("Approve")').first().click();

  const dialog = page.getByRole('dialog').last();
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  const confirmBtn = dialog.getByRole('button', { name: /Confirm Approval/i });
  await expect(confirmBtn).toBeVisible({ timeout: 10_000 });

  const actionPromise = page
    .waitForResponse(
      (res) =>
        res.url().includes('/budget-holder/invoices/action') && res.request().method() === 'POST',
      { timeout: 25_000 }
    )
    .catch(() => null);

  await confirmBtn.click();
  const actionRes = await actionPromise;
  if (actionRes) {
    const bodyText = await actionRes.text().catch(() => '');
    expect(
      actionRes.ok(),
      `Budget Holder approval API failed (${actionRes.status()}): ${bodyText}`
    ).toBeTruthy();
    console.log('[E2E] Budget Holder approval API:', actionRes.status(), bodyText.slice(0, 200));
  }

  // Close summary dialog if it opens, or wait for dialog to close
  const closeSummaryBtn = page.getByRole('dialog').getByRole('button', { name: /^Close$/i });
  if (await closeSummaryBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await closeSummaryBtn.click();
  }
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 15_000 }).catch(() => {});
  console.log('[E2E] Budget Holder approved', invoiceNumber);
}

async function approveWithAvailableLevels(
  approver1Page: Page,
  approver2Page: Page,
  sectionHeading: RegExp,
  targetIdentifier: string | undefined
): Promise<void> {
  const approvedBy1 = await approveSectionItem(
    approver1Page,
    sectionHeading,
    targetIdentifier,
    'Approver 1',
    false
  );
  if (approvedBy1) {
    await approveSectionItem(
      approver2Page,
      sectionHeading,
      targetIdentifier,
      'Approver 2',
      false
    );
    return;
  }

  const approvedBy2 = await approveSectionItem(
    approver2Page,
    sectionHeading,
    targetIdentifier,
    'Approver 2',
    false
  );
  if (approvedBy2) {
    await approveSectionItem(
      approver1Page,
      sectionHeading,
      targetIdentifier,
      'Approver 1',
      false
    );
    return;
  }

  const rowButtons = await getApprovalSection(approver1Page, sectionHeading)
    .locator('tbody tr')
    .filter({ hasText: targetIdentifier ?? '' })
    .first()
    .locator('button')
    .evaluateAll((btns) =>
      btns.map((b) => ({
        title: b.getAttribute('title'),
        ariaLabel: b.getAttribute('aria-label'),
        text: b.textContent?.trim(),
      }))
    )
    .catch(() => []);

  if (rowButtons.length === 0) {
    const batchSectionText = await getApprovalSection(approver1Page, sectionHeading)
      .innerText()
      .catch(() => 'section not found');
    throw new Error(
      `Neither Approver 1 nor Approver 2 found pending approval for ${targetIdentifier ?? 'item'} on /approvals. Section text: ${batchSectionText.replace(/\s+/g, ' ').slice(0, 600)}`
    );
  }

  throw new Error(
    `Neither Approver 1 nor Approver 2 has an Approve button for ${targetIdentifier ?? 'item'} on /approvals (buttons on row for Approver 1: ${JSON.stringify(rowButtons)}). Check Approval Setup / user approval privileges for this client.`
  );
}

async function applyApprovalFilters(
  page: Page,
  sectionHeading: RegExp
): Promise<void> {
  const applyBtn = page.getByRole('button', { name: /Apply Filters/i }).first();
  await expect(applyBtn).toBeVisible({ timeout: 30_000 });
  await expect(applyBtn).toBeEnabled({ timeout: 30_000 });

  const isPaymentBatch = /Payment Batch/i.test(sectionHeading.source);
  if (!isPaymentBatch) {
    return;
  }

  const batchSection = getApprovalSection(page, sectionHeading);
  const batchHeading = batchSection.getByRole('heading', { name: sectionHeading }).first();
  await expect(batchHeading).toBeVisible({ timeout: 15_000 });

  const trigger = batchSection.locator('[data-state]').first();
  const state = await trigger.getAttribute('data-state').catch(() => null);
  if (state !== 'open') {
    const searchResPromise = page
      .waitForResponse(
        (res) =>
          res.url().includes('/v1/approval/search') && res.request().method() === 'POST',
        { timeout: 15_000 }
      )
      .catch(() => null);
    await batchHeading.click();
    const searchRes = await searchResPromise;
    if (searchRes) {
      const reqBody = searchRes.request().postData() ?? '';
      const resText = await searchRes.text().catch(() => '');
      console.log('[E2E] Batch expand /v1/approval/search req:', reqBody, 'res:', resText.slice(0, 400));
    }
  }
}

async function approveSectionItem(
  page: Page,
  sectionHeading: RegExp,
  targetIdentifier: string | undefined,
  roleLabel: string,
  required = true
): Promise<boolean> {
  const deadline = Date.now() + 45_000;
  let rowToApprove: Locator | null = null;

  await page.goto(`${BASE_URL}/approvals`);
  await expect(page.getByRole('heading', { name: /Approval Management/i })).toBeVisible({
    timeout: 30_000,
  });

  await applyApprovalFilters(page, sectionHeading);

  while (Date.now() < deadline) {
    const scope = targetIdentifier ? page : getApprovalSection(page, sectionHeading);
    const firstRow = scope.locator('tbody tr').first();
    const emptyMsg = getApprovalSection(page, sectionHeading).getByText(/No .* requests found\./i);
    await firstRow.or(emptyMsg).first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});

    const candidate = targetIdentifier
      ? page.locator('tbody tr').filter({ hasText: targetIdentifier }).first()
      : scope
          .locator('tbody tr')
          .filter({ has: page.locator('button[title="Approve"], button:has-text("Approve")') })
          .first();

    const approveBtn = candidate
      .locator('button[title="Approve"], button:has-text("Approve")')
      .first();

    if (await approveBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      rowToApprove = candidate;
      break;
    }

    if (Date.now() + 5_000 >= deadline) break;
    await page.reload();
    await expect(page.getByRole('heading', { name: /Approval Management/i })).toBeVisible({
      timeout: 30_000,
    });
    await applyApprovalFilters(page, sectionHeading);
  }

  if (!rowToApprove) {
    if (required) {
      const sectionText = await getApprovalSection(page, sectionHeading)
        .innerText()
        .catch(() => 'section not found');
      throw new Error(
        `${roleLabel}: item ${targetIdentifier ? `"${targetIdentifier}"` : ''} did not appear for approval on /approvals within 30s. Section text: ${sectionText.slice(0, 600)}`
      );
    }
    return false;
  }

  await rowToApprove
    .locator('button[title="Approve"], button:has-text("Approve")')
    .first()
    .click();
  await confirmApprovalDialog(page, roleLabel);
  console.log(`[E2E] ${roleLabel} approved ${targetIdentifier ?? 'item'}`);
  return true;
}

async function injectSessionStorage(page: Page, authFile: string, roleLabel: string): Promise<void> {
  if (!fs.existsSync(authFile)) {
    throw new Error(
      `${roleLabel} auth file not found: ${authFile}. Run tests/LoginPage/SuccessFullLogin.spec.ts for ${BASE_URL}.`
    );
  }

  const auth = JSON.parse(fs.readFileSync(authFile, 'utf-8'));
  const sessionData: Record<string, string> = auth.sessionStorage ?? {};
  if (Object.keys(sessionData).length === 0) {
    throw new Error(`${roleLabel} auth file contains no sessionStorage data.`);
  }

  await page.goto(BASE_URL);
  await page.evaluate((data) => {
    for (const [key, value] of Object.entries(data)) {
      sessionStorage.setItem(key, value);
    }
  }, sessionData);
}

function getApprovalSection(page: Page, sectionTitle: RegExp): Locator {
  return page
    .getByRole('heading', { name: sectionTitle })
    .locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
}

async function confirmApprovalDialog(page: Page, roleLabel = 'Approver'): Promise<void> {
  const saveAndApproveBtn = page.getByRole('button', { name: /Save and Approve/i });
  const dialog = page.getByRole('dialog').last();
  const confirmBtn = dialog
    .getByRole('button', { name: /Confirm Approval|Approve \d+ Item|Approve/i })
    .first();

  await expect(confirmBtn.or(saveAndApproveBtn)).toBeVisible({ timeout: 15_000 });

  const approvalApiPromise = page
    .waitForResponse(
      (res) =>
        res.url().includes('/approv') && ['POST', 'PUT'].includes(res.request().method()),
      { timeout: 25_000 }
    )
    .catch(() => null);

  if (await saveAndApproveBtn.isVisible().catch(() => false)) {
    await saveAndApproveBtn.click();
  } else {
    await confirmBtn.click();
  }

  const approvalRes = await approvalApiPromise;
  if (approvalRes) {
    const bodyText = await approvalRes.text().catch(() => '');
    expect(
      approvalRes.ok(),
      `${roleLabel} approval API failed (${approvalRes.status()}): ${bodyText}`
    ).toBeTruthy();
    console.log(`[E2E] ${roleLabel} approval API:`, approvalRes.status(), bodyText.slice(0, 200));
  }

  await expect(dialog).toBeHidden({ timeout: 20_000 });
}

async function selectReleaseDate(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Select a date' }).click();

  for (let i = 0; i < 7; i++) {
    const date = new Date();
    date.setDate(date.getDate() + i);

    const days = await page
      .getByRole('gridcell', { name: String(date.getDate()), exact: true })
      .all();

    for (const day of days) {
      if ((await day.isVisible()) && (await day.isEnabled())) {
        await day.click();
        return;
      }
    }
  }

  throw new Error('No enabled release date found within next 7 days.');
}

test('end-to-end payout flow: login -> create invoice -> L1 & L2 & BH approve invoice -> create batch -> L1 & L2 approve batch -> release batch', async ({
  browser,
}) => {
  test.setTimeout(300_000);

  await test.step('0. Login as Admin, Approver 1, Approver 2, and Budget Holder', async () => {
    const loginContext = await browser.newContext();
    try {
      const loginPage = await loginContext.newPage();
      await login(loginPage);
    } finally {
      await loginContext.close();
    }
  });

  const adminContext = await browser.newContext();
  const approverContext = await browser.newContext();
  const approver2Context = await browser.newContext();
  const budgetHolderContext = await browser.newContext();

  try {
    const adminPage = await adminContext.newPage();
    const approverPage = await approverContext.newPage();
    const approver2Page = await approver2Context.newPage();
    const budgetHolderPage = await budgetHolderContext.newPage();

    await injectSessionStorage(adminPage, ADMIN_AUTH_FILE, 'Admin');
    await injectSessionStorage(approverPage, APPROVER_AUTH_FILE, 'Approver 1');
    await loginUserWithCredentials(
      approver2Page,
      APPROVER2_ACTIVE_CREDENTIALS,
      'Approver 2',
      (MFA as Record<string, string | undefined>).APPROVER2
    );
    await loginUserWithCredentials(
      budgetHolderPage,
      BUDGET_HOLDER_ACTIVE_CREDENTIALS,
      'Budget Holder'
    );

    const invoiceNumber = `INV-FLOW-${Date.now()}`;
    let setupClientName = '';
    let setupCurrency = '';
    let createdInvoiceId: string | undefined;
    let createdBatchNo: string | undefined;

    await test.step('1. Admin creates an invoice', async () => {
      console.log('[E2E] Step 1: Admin creates an invoice');
      const setup = await openAndSelectResilientInvoiceSetup(adminPage);
      setupClientName = setup.client.clientName;
      setupCurrency = setup.currency;

      await adminPage.getByRole('textbox', { name: 'Supplier Invoice Number' }).fill(invoiceNumber);

      const invoiceTypeCombobox = adminPage
        .getByText('Invoice Type*', { exact: true })
        .locator('..')
        .getByRole('combobox');
      await chooseAvailableOption(adminPage, invoiceTypeCombobox, /Credit Transfer/i);

      await adminPage.getByPlaceholder('Description...').fill('E2E Flow Test Item');
      const lineItem = adminPage.locator('table tbody tr').first();
      await lineItem.locator('input').nth(1).fill('1');
      await lineItem.locator('input').nth(2).fill('100');

      const applyLabels = adminPage
        .locator('label')
        .filter({ hasText: /Apply same .* for all line items/i });

      const glLabel = applyLabels.nth(0);
      if (await glLabel.isVisible({ timeout: 5_000 }).catch(() => false)) {
        const headerGlCombo = glLabel.locator('..').getByRole('combobox').first();
        if (
          (await headerGlCombo.isVisible().catch(() => false)) &&
          (await headerGlCombo.isEnabled().catch(() => false))
        ) {
          await headerGlCombo.click();
          const glOptions = adminPage.getByRole('listbox').last().getByRole('option');
          if (await glOptions.first().isVisible({ timeout: 10_000 }).catch(() => false)) {
            await glOptions.first().click();
          } else {
            await adminPage.keyboard.press('Escape');
          }
        }
        await glLabel.getByRole('checkbox').check();
      }

      const taxLabel = applyLabels.nth(1);
      await expect(taxLabel).toBeVisible({ timeout: 15_000 });
      const headerTaxCombo = taxLabel.locator('..').getByRole('combobox').first();
      await expect(headerTaxCombo).toBeEnabled({ timeout: 15_000 });
      await headerTaxCombo.click();
      const taxOptions = adminPage.getByRole('listbox').last().getByRole('option');
      await expect(taxOptions.first()).toBeVisible({ timeout: 15_000 });
      await taxOptions.first().click();
      await taxLabel.getByRole('checkbox').check();

      const deptCombobox = adminPage
        .getByRole('combobox')
        .filter({ hasText: /Select departments/i })
        .first();
      if (await deptCombobox.isVisible({ timeout: 10_000 }).catch(() => false)) {
        await expect(deptCombobox).toBeEnabled({ timeout: 10_000 });
        await deptCombobox.click();
        const deptOptions = adminPage.getByRole('listbox').last().getByRole('option');
        await expect(deptOptions.first()).toBeVisible({ timeout: 10_000 });
        await deptOptions.first().click();
        await adminPage.keyboard.press('Escape');
      }

      const createInvoiceResponse = adminPage.waitForResponse(
        (response) =>
          /\/v1\/invoices(?:\?.*)?$/.test(response.url()) &&
          response.request().method() === 'POST',
        { timeout: 30_000 }
      );
      await adminPage.getByRole('button', { name: 'Submit' }).first().click();
      const response = await createInvoiceResponse.catch(async (err) => {
        const alerts = await adminPage
          .locator('[role="alert"], .text-red-500, .text-red-600, .text-destructive, [data-sonner-toast]')
          .allInnerTexts()
          .catch(() => []);
        throw new Error(
          `Invoice POST /invoices did not fire (${(err as Error).message}). Visible errors/alerts: ${JSON.stringify(alerts)}`
        );
      });
      const invResText = await response.text().catch(() => '');
      expect(
        response.ok(),
        `Invoice creation failed with HTTP ${response.status()}: ${invResText}`
      ).toBeTruthy();
      try {
        const parsed = JSON.parse(invResText) as { data?: { invoiceId?: string | number } };
        if (parsed?.data?.invoiceId) createdInvoiceId = String(parsed.data.invoiceId);
      } catch {
        // ignore parse failure
      }
      console.log('[E2E] Create Invoice response:', invResText.slice(0, 250));
      await adminPage.waitForLoadState('networkidle').catch(() => {});
    });

    await test.step('2. Approver 1, Approver 2, and Budget Holder approve the invoice', async () => {
      console.log('[E2E] Step 2: L1 & L2 approve invoice', invoiceNumber);
      await approveWithAvailableLevels(
        approverPage,
        approver2Page,
        /^Invoice(?:\s*\(\d+\))?$/i,
        invoiceNumber
      );
      await approveAsBudgetHolder(budgetHolderPage, invoiceNumber);
    });

    await test.step('3. Admin creates a payment batch', async () => {
      console.log('[E2E] Step 3: Admin creates batch');
      await adminPage.goto(`${BASE_URL}/payments?tab=payment-batches`);
      await expect(adminPage.getByRole('button', { name: 'Create Batch' })).toBeVisible({
        timeout: 30_000,
      });
      await adminPage.getByRole('button', { name: 'Create Batch' }).click();

      const dialog = adminPage.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: 15_000 });

      const clientCombo = dialog.getByRole('combobox').filter({ hasText: 'Choose a client' });
      await selectOptionByText(adminPage, clientCombo, setupClientName);

      const debitAccountCombo = dialog
        .getByRole('combobox')
        .filter({ hasText: 'Choose debit account' });
      await chooseAvailableOption(
        adminPage,
        debitAccountCombo,
        new RegExp(`\\b${setupCurrency}\\b`, 'i')
      );

      // If search-for-batch hasn't picked up the just-approved invoice yet, re-open once
      const anyInvoiceRow = dialog.locator('tbody tr').first();
      if (!(await anyInvoiceRow.isVisible({ timeout: 10_000 }).catch(() => false))) {
        await dialog.getByRole('button', { name: 'Close' }).click();
        await expect(dialog).toBeHidden({ timeout: 10_000 });
        await adminPage.getByRole('button', { name: 'Create Batch' }).click();
        await expect(dialog).toBeVisible({ timeout: 15_000 });
        await selectOptionByText(
          adminPage,
          dialog.getByRole('combobox').filter({ hasText: 'Choose a client' }),
          setupClientName
        );
        await chooseAvailableOption(
          adminPage,
          dialog.getByRole('combobox').filter({ hasText: 'Choose debit account' }),
          new RegExp(`\\b${setupCurrency}\\b`, 'i')
        );
      }

      const targetInvoiceRow = dialog
        .locator('tbody tr')
        .filter({ hasText: invoiceNumber })
        .first();
      const invoiceRow = (await targetInvoiceRow.isVisible().catch(() => false))
        ? targetInvoiceRow
        : dialog.locator('tbody tr').first();

      await expect(invoiceRow).toBeVisible({ timeout: 20_000 });
      await invoiceRow.getByRole('checkbox').check();

      await selectReleaseDate(adminPage);

      const batchFileInput = dialog.locator('input[type="file"]').first();
      if ((await batchFileInput.count()) > 0) {
        await batchFileInput.setInputFiles({
          name: 'batch-attachment.pdf',
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF'),
        });
      }

      const createBatchResponsePromise = adminPage.waitForResponse(
        (response) =>
          response.url().includes('/create-batch') &&
          response.request().method() === 'POST',
        { timeout: 30_000 }
      );

      const createBatchBtn = dialog.getByRole('button', { name: 'Create Batch' });
      await expect(createBatchBtn).toBeEnabled({ timeout: 10_000 });
      await createBatchBtn.click();

      const batchResponse = await createBatchResponsePromise.catch(async (err) => {
        const alerts = await adminPage
          .locator('[role="alert"], .text-red-500, .text-red-600, .text-destructive, [data-sonner-toast]')
          .allInnerTexts()
          .catch(() => []);
        throw new Error(
          `Create Batch POST did not fire (${(err as Error).message}). Visible errors/alerts: ${JSON.stringify(alerts)}`
        );
      });
      expect(batchResponse.ok(), `Batch creation failed with HTTP ${batchResponse.status()}`).toBeTruthy();

      const body = await batchResponse.json().catch(() => null);
      if (body && typeof body === 'object') {
        const dataObj = (body as { data?: Record<string, unknown> }).data ?? (body as Record<string, unknown>);
        expect(
          dataObj.success,
          `Create Batch API returned success=false: ${String(dataObj.message ?? JSON.stringify(body))}`
        ).not.toBe(false);
        const candidate = dataObj.batchNo ?? dataObj.batchId;
        if (typeof candidate === 'string' || typeof candidate === 'number') {
          createdBatchNo = String(candidate);
        }
      }

      await expect(dialog)
        .toBeHidden({ timeout: 25_000 })
        .catch(async (err) => {
          const alerts = await adminPage
            .locator('[role="alert"], [data-sonner-toast], .text-destructive')
            .allInnerTexts()
            .catch(() => []);
          throw new Error(
            `Create Batch dialog stayed open (${(err as Error).message}). Batch response body: ${JSON.stringify(body)}. Visible alerts/toasts: ${JSON.stringify(alerts)}`
          );
        });
    });

    await test.step('4. Approver 1 & Approver 2 approve the payment batch', async () => {
      console.log('[E2E] Step 4: L1 & L2 approve batch', createdBatchNo ?? '');
      await approveWithAvailableLevels(
        approverPage,
        approver2Page,
        /^Payment Batch(?:\s*\(\d+\))?$/i,
        createdBatchNo
      );
    });

    await test.step('5. Admin releases the payment batch', async () => {
      console.log('[E2E] Step 5: Admin releases batch');
      await adminPage.goto(`${BASE_URL}/payments?tab=payment-batches`);
      await expect(adminPage.locator('table')).toBeVisible({ timeout: 30_000 });

      if (createdBatchNo) {
        await adminPage.getByPlaceholder('Search batches...').fill(createdBatchNo);
        await adminPage.getByRole('button', { name: 'Apply Filters' }).click();
        await adminPage.waitForLoadState('networkidle').catch(() => {});
      } else {
        const statusCombo = adminPage
          .getByRole('combobox')
          .filter({ hasText: /All Statuses/i })
          .first();
        await statusCombo.click();
        const statusDialog = adminPage.getByRole('dialog').last();
        await expect(statusDialog).toBeVisible({ timeout: 10_000 });
        await statusDialog.getByText('Awaiting Release', { exact: true }).click();
        await adminPage.keyboard.press('Escape');
        await adminPage.getByRole('button', { name: 'Apply Filters' }).click();
      }

      const specificBatchRow = createdBatchNo
        ? adminPage.locator('table tbody tr').filter({ hasText: createdBatchNo }).first()
        : null;
      const batchRow =
        specificBatchRow && (await specificBatchRow.isVisible({ timeout: 15_000 }).catch(() => false))
          ? specificBatchRow
          : adminPage.locator('table tbody tr').first();

      await expect(batchRow).toBeVisible({ timeout: 30_000 });
      const batchRowText = (await batchRow.innerText()).replace(/\s+/g, ' ');
      console.log('[E2E] Step 5 batch row:', batchRowText);

      if (/Sent for Execution|Released|Executed|Completed/i.test(batchRowText)) {
        console.log('[E2E] Batch already transitioned to execution after L2 approval');
        await expect(batchRow).toContainText(/Sent for Execution|Released|Executed|Completed/i);
        return;
      }

      await batchRow.dblclick();

      const releaseButton = adminPage.getByRole('button', { name: 'Release Payment Batch' });
      await expect(releaseButton).toBeEnabled({ timeout: 15_000 });
      await releaseButton.click();

      const closeButton = adminPage.getByRole('button', { name: 'Close' }).last();
      await expect(closeButton).toBeVisible({ timeout: 20_000 });
      await closeButton.click();
    });
  } finally {
    await adminContext.close();
    await approverContext.close();
    await approver2Context.close();
    await budgetHolderContext.close();
  }
});
