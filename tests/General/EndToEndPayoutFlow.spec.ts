import { test, expect, type APIResponse, type Locator, type Page } from '../utils/reportingFixture.js';
import {
  BASE_URL,
  E2E_CLIENT_NAME,
  E2E_SUPPLIER_NAME,
} from '../utils/config.js';
import {
  injectRoleAuth,
  validateE2EPayoutConfiguration,
  type AuthRole,
} from '../utils/roleAuth.js';
import {
  chooseAvailableOption,
  type InvoiceSetup,
} from '../utils/invoiceTestData.js';
import {
  attachBusinessValidations,
  attachReportMetadata,
  attachTestData,
  type BusinessValidationMetadata,
  type TestDataMetadata,
  type ApiDiagnosticsCollector,
} from '../utils/reportingMetadata.js';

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

async function assertSuccessfulResponse(response: APIResponse, operation: string): Promise<Record<string, unknown>> {
  expect(response.ok(), `${operation} failed with HTTP ${response.status()}`).toBeTruthy();
  const body: unknown = await response.json().catch(() => null);
  const root = asRecord(body);
  const data = asRecord(root.data);
  const businessSuccess = typeof data.success === 'boolean' ? data.success : root.success;
  expect(businessSuccess, `${operation} returned a business-level failure.`).not.toBe(false);
  return Object.keys(data).length > 0 ? data : root;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

async function openAndSelectApprovedInvoiceSetup(
  page: Page,
  diagnostics: ApiDiagnosticsCollector,
  clientName: string,
  supplierName: string
): Promise<InvoiceSetup> {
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

  const validClients = clients.filter(
    (client) =>
      Number(client.clientId) > 0
      && client.clientName.trim().toLocaleLowerCase() === clientName.trim().toLocaleLowerCase()
  );
  if (validClients.length === 0) {
    throw new Error('Configured E2E client was not returned by the authenticated client list.');
  }

  for (let start = 0; start < validClients.length; start += 10) {
    const batch = validClients.slice(start, start + 10);
    const results = await Promise.all(
      batch.map(async (client) => {
        const [detailsRes, suppliersRes] = await Promise.all([
          diagnostics.requestDirect({
            method: 'GET',
            url: `${apiBaseUrl}/v1/clients/${client.clientId}`,
            step: 'Select approved E2E client and supplier',
            send: () => page.request.get(`${apiBaseUrl}/v1/clients/${client.clientId}`, { headers }),
          }),
          diagnostics.requestDirect({
            method: 'GET',
            url: `${apiBaseUrl}/v1/supplierList/${client.clientId}`,
            step: 'Select approved E2E client and supplier',
            send: () => page.request.get(`${apiBaseUrl}/v1/supplierList/${client.clientId}`, { headers }),
          }),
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


      // console.log('[E2E Client Eligibility]', {
      //   allowedCurrencies,
      //   hasGlCode,
      //   isAutoPay,
      //   isBudgetHolder,
      //   availableSupplierCount: suppliers.length,
      // });

      const { client, allowedCurrencies, hasGlCode, isAutoPay, isBudgetHolder, suppliers } = item;

      console.log('[E2E Client Eligibility]', {
        allowedCurrencies,
        hasGlCode,
        isAutoPay,
        isBudgetHolder,
        availableSupplierCount: suppliers.length,
      });

      const selectedSuppliers = suppliers.filter(
        (supplier) =>
          supplier.supplierName.trim().toLocaleLowerCase()
          === supplierName.trim().toLocaleLowerCase()
      );


      console.log('[E2E Supplier Eligibility]', {
        matchingSupplierCount: selectedSuppliers.length,
      });

      for (const supplier of selectedSuppliers) {

        const accountsUrl = `${apiBaseUrl}/v1/suppliers/${supplier.supplierId}/bank-accounts`;
        const accountsRes = await diagnostics.requestDirect({
          method: 'GET',
          url: accountsUrl,
          step: 'Verify approved supplier currency account',
          send: () => page.request.get(accountsUrl, { headers }),
        });
        if (!accountsRes.ok()) continue;

        const body = (await accountsRes.json()) as
          | { data?: SupplierBankCandidate[] }
          | SupplierBankCandidate[];
        const accounts = Array.isArray(body) ? body : body.data || [];
        // const activeAccount = accounts.find(
        //   (acc) =>
        //     acc.bankAccountId &&
        //     (acc.activeStatus === undefined || acc.activeStatus === 1) &&
        //     acc.defaultCurrency
        // );


        console.log('[E2E Account Eligibility]', {
          accountCount: accounts.length,
          accounts: accounts.map((acc) => ({
            hasBankAccountId: Boolean(acc.bankAccountId),
            activeStatus: acc.activeStatus,
            currency: acc.defaultCurrency,
          })),
        });

        const activeAccount = accounts.find(
          (acc) =>
            acc.bankAccountId &&
            (acc.activeStatus === undefined || acc.activeStatus === 1) &&
            acc.defaultCurrency &&
            allowedCurrencies?.some(
              (ccy) =>
                ccy.toUpperCase() ===
                acc.defaultCurrency?.toUpperCase()
            )
        );


        console.log('[E2E Account Eligibility]', {
          accountCount: accounts.length,
          accounts: accounts.map((acc) => ({
            hasBankAccountId: Boolean(acc.bankAccountId),
            activeStatus: acc.activeStatus,
            currency: acc.defaultCurrency,
          })),
        });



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

        if (matchesAllowedCcy && hasGlCode && !isAutoPay && isBudgetHolder) {
          chosen = candidate;
          break;
        }
      }
      if (chosen) break;
    }
    if (chosen) break;
  }

  if (!chosen) {
    throw new Error(
      'The configured E2E client and supplier do not satisfy the required invoice currency, active supplier account, GL, non-autopay, and Budget Holder approval configuration.'
    );
  }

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
    throw new Error(
      'Budget Holder invoice approval was unavailable for the generated invoice.'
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
  if (!actionRes) {
    throw new Error('Budget Holder approval did not receive an API response.');
  }
  await assertSuccessfulResponse(actionRes, 'Budget Holder invoice approval');

  // Close summary dialog if it opens, or wait for dialog to close
  const closeSummaryBtn = page.getByRole('dialog').getByRole('button', { name: /^Close$/i });
  if (await closeSummaryBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await closeSummaryBtn.click();
  }
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 15_000 });
}

async function approveWithAvailableLevels(
  approver1Page: Page,
  approver2Page: Page,
  sectionHeading: RegExp,
  targetIdentifier: string | undefined,
  onApproved?: (role: string) => void
): Promise<string[]> {
  const approve = async (page: Page, role: string): Promise<boolean> => {
    let completed = false;
    await test.step(`${sectionHeading.source} approval — ${role}`, async () => {
      completed = await approveSectionItem(page, sectionHeading, targetIdentifier, role, false);
    });
    if (completed) onApproved?.(role);
    return completed;
  };
  const approvedBy1 = await approve(approver1Page, 'Approver 1');
  if (approvedBy1) {
    const approvedBy2 = await approve(approver2Page, 'Approver 2');
    if (!approvedBy2) throw new Error('Approver 2 approval was not completed.');
    return ['Approver 1', 'Approver 2'];
  }

  const approvedBy2 = await approve(approver2Page, 'Approver 2');
  if (approvedBy2) {
    const approvedBy1After = await approve(approver1Page, 'Approver 1');
    if (!approvedBy1After) throw new Error('Approver 1 approval was not completed.');
    return ['Approver 2', 'Approver 1'];
  }

  throw new Error(
    `Neither Approver 1 nor Approver 2 had an available approval action for the generated ${sectionHeading.source}.`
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
    await searchResPromise;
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
      throw new Error(
        `${roleLabel}: the generated item did not appear in the required approval queue.`
      );
    }
    return false;
  }

  await rowToApprove
    .locator('button[title="Approve"], button:has-text("Approve")')
    .first()
    .click();
  await confirmApprovalDialog(page, roleLabel);
  return true;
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
  if (!approvalRes) {
    throw new Error(`${roleLabel} approval did not receive an API response.`);
  }
  await assertSuccessfulResponse(approvalRes, `${roleLabel} approval`);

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

test('E2E payout smoke: create and approve invoice and batch; release requires opt-in', async ({
  browser,
  apiDiagnostics,
}, testInfo) => {
  test.setTimeout(300_000);
  const releaseOptIn = process.env.E2E_ALLOW_BATCH_RELEASE === '1';
  const invoiceNumber = `INV-FLOW-${Date.now()}`;
  const validations: BusinessValidationMetadata[] = [];
  const recordedSteps = new Set<string>();
  const plannedSteps = [
    'Configuration preflight',
    'Authentication outcome — Admin',
    'Authentication outcome — Approver 1',
    'Authentication outcome — Approver 2',
    'Authentication outcome — Budget Holder',
    'Client and supplier selection',
    'Invoice creation',
    'Invoice approval: Approver 1',
    'Invoice approval: Approver 2',
    'Invoice approval: Budget Holder',
    'Payment batch creation',
    'Payment batch approval: Approver 1',
    'Payment batch approval: Approver 2',
    'Batch release',
  ];
  const recordValidation = (
    scenario: string,
    status: 'Passed' | 'Failed' | 'Not run',
    expectedBehaviour: string,
    actualBehaviour: string
  ) => {
    recordedSteps.add(scenario);
    const validation: BusinessValidationMetadata = {
      expected: status !== 'Failed',
      scenario,
      expectedBehaviour,
      actualBehaviour,
      status,
      ...(status === 'Failed' ? { failureCategory: 'execution_failure' } : {}),
    };
    const previousIndex = validations.findIndex((entry) => entry.scenario === scenario);
    if (previousIndex >= 0) validations[previousIndex] = validation;
    else validations.push(validation);
  };
  const runStep = async <T>(
    scenario: string,
    expectedBehaviour: string,
    action: () => Promise<T>
  ): Promise<T> => {
    apiDiagnostics.setStep(scenario);
    try {
      const result = await test.step(scenario, action);
      recordValidation(scenario, 'Passed', expectedBehaviour, 'Completed and verified.');
      return result;
    } catch (error) {
      recordValidation(scenario, 'Failed', expectedBehaviour, 'Failed; see the Playwright error and API diagnostics.');
      throw error;
    }
  };
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  let setupCurrency = '';
  let createdInvoiceId: string | undefined;
  let createdBatchNo: string | undefined;
  let observedBatchStatus = 'Not captured';

  try {
    await attachReportMetadata(testInfo, {
      testCaseId: 'E2E-PAYOUT-001',
      module: 'General',
      scenario: testInfo.title,
      preconditions: 'Four role snapshots and explicitly approved environment-specific E2E data.',
      expectedResult: releaseOptIn
        ? 'Invoice and batch approvals complete; release is attempted only with explicit opt-in.'
        : 'Invoice and batch approvals complete; execution stops before release.',
    });
    await runStep(
      'Configuration preflight',
      'All four role credentials and approved E2E client/supplier are configured. MFA secrets are required only when challenged.',
      async () => validateE2EPayoutConfiguration()
    );
    const adminContext = await browser.newContext();
    contexts.push(adminContext);
    const approverContext = await browser.newContext();
    contexts.push(approverContext);
    const approver2Context = await browser.newContext();
    contexts.push(approver2Context);
    const budgetHolderContext = await browser.newContext();
    contexts.push(budgetHolderContext);

    const pages: Record<AuthRole, Page> = {
      admin: await adminContext.newPage(),
      approver: await approverContext.newPage(),
      approver2: await approver2Context.newPage(),
      budgetHolder: await budgetHolderContext.newPage(),
    };
    for (const page of Object.values(pages)) apiDiagnostics.watchPage(page);

    const roles: Array<[AuthRole, string]> = [
      ['admin', 'Admin'],
      ['approver', 'Approver 1'],
      ['approver2', 'Approver 2'],
      ['budgetHolder', 'Budget Holder'],
    ];
    for (const [role, label] of roles) {
      await runStep(
        `Authentication outcome — ${label}`,
        `${label} snapshot matches the selected environment and protected-page access is valid.`,
        () => injectRoleAuth(pages[role], role)
      );
    }

    const adminPage = pages.admin;
    const approverPage = pages.approver;
    const approver2Page = pages.approver2;
    const budgetHolderPage = pages.budgetHolder;

    const setup = await runStep(
      'Client and supplier selection',
      'The configured approved client and supplier have the required active currency account, GL, and Budget Holder workflow.',
      () => openAndSelectApprovedInvoiceSetup(
        adminPage,
        apiDiagnostics,
        E2E_CLIENT_NAME,
        E2E_SUPPLIER_NAME
      )
    );
    setupCurrency = setup.currency;

    await runStep(
      'Invoice creation',
      'Invoice creation API succeeds and the generated invoice reference is correlated.',
      async () => {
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
      const response = await createInvoiceResponse.catch(() => {
        throw new Error('Invoice create request was not observed.');
      });
      const responseData = await assertSuccessfulResponse(response, 'Invoice creation');
      const invoiceId = responseData.invoiceId;
      if (typeof invoiceId === 'string' || typeof invoiceId === 'number') {
        createdInvoiceId = String(invoiceId);
      }
      await adminPage.waitForLoadState('networkidle').catch(() => {});
    });

    await runStep(
      'Invoice approvals: Approver 1 and Approver 2',
      'Both required approver accounts successfully approve the generated invoice.',
      async () => approveWithAvailableLevels(
        approverPage,
        approver2Page,
        /^Invoice(?:\s*\(\d+\))?$/i,
        invoiceNumber,
        (role) => {
          const scenario = `Invoice approval: ${role}`;
          apiDiagnostics.setStep(scenario);
          recordValidation(scenario, 'Passed', `${role} approves the invoice.`, 'Approval response succeeded.');
        }
      )
    );
    await runStep(
      'Invoice approval: Budget Holder',
      'Budget Holder approves the generated invoice.',
      () => approveAsBudgetHolder(budgetHolderPage, invoiceNumber)
    );

    await runStep(
      'Payment batch creation',
      'A batch is created containing the generated invoice and its returned batch reference is captured.',
      async () => {
      await adminPage.goto(`${BASE_URL}/payments?tab=payment-batches`);
      await expect(adminPage.getByRole('button', { name: 'Create Batch' })).toBeVisible({
        timeout: 30_000,
      });
      await adminPage.getByRole('button', { name: 'Create Batch' }).click();

      const dialog = adminPage.getByRole('dialog');
      await expect(dialog).toBeVisible({ timeout: 15_000 });

      const clientCombo = dialog.getByRole('combobox').filter({ hasText: 'Choose a client' });
      await selectOptionByText(adminPage, clientCombo, E2E_CLIENT_NAME);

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
          E2E_CLIENT_NAME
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
      await expect(targetInvoiceRow).toBeVisible({ timeout: 20_000 });
      await targetInvoiceRow.getByRole('checkbox').check();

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

      const batchResponse = await createBatchResponsePromise.catch(() => {
        throw new Error('Payment batch creation request was not observed.');
      });
      const batchData = await assertSuccessfulResponse(batchResponse, 'Payment batch creation');
      const candidate = batchData.batchNo ?? batchData.batchId;
      if (typeof candidate !== 'string' && typeof candidate !== 'number') {
        throw new Error('Payment batch creation succeeded without a correlatable batch reference.');
      }
      createdBatchNo = String(candidate);

      await expect(dialog).toBeHidden({ timeout: 25_000 });
    });

    if (!createdBatchNo) {
      throw new Error('Cannot continue without the created payment batch reference.');
    }

    await runStep(
      'Payment batch approvals: Approver 1 and Approver 2',
      'Both required approver accounts successfully approve the created payment batch.',
      async () => approveWithAvailableLevels(
        approverPage,
        approver2Page,
        /^Payment Batch(?:\s*\(\d+\))?$/i,
        createdBatchNo,
        (role) => {
          const scenario = `Payment batch approval: ${role}`;
          apiDiagnostics.setStep(scenario);
          recordValidation(scenario, 'Passed', `${role} approves the payment batch.`, 'Approval response succeeded.');
        }
      )
    );

    if (!releaseOptIn) {
      await test.step('Batch release — Not run (explicit opt-in is disabled)', async () => {});
      recordValidation(
        'Batch release',
        'Not run',
        'Release the payment batch only when E2E_ALLOW_BATCH_RELEASE=1 is explicitly enabled.',
        'Not run; this execution scope stopped before payment release.'
      );
    } else {
      try {
        const releaseOutcome = await runStep(
          'Batch release — explicit opt-in',
          'The generated batch is explicitly released and its resulting application status is verified.',
          async () => {
            await adminPage.goto(`${BASE_URL}/payments?tab=payment-batches`);
            await expect(adminPage.locator('table')).toBeVisible({ timeout: 30_000 });
            await adminPage.getByPlaceholder('Search batches...').fill(createdBatchNo);
            await adminPage.getByRole('button', { name: 'Apply Filters' }).click();
            await adminPage.waitForLoadState('networkidle').catch(() => {});

            const batchRow = adminPage.locator('table tbody tr')
              .filter({ hasText: createdBatchNo })
              .first();
            await expect(batchRow).toBeVisible({ timeout: 30_000 });
            const initialText = (await batchRow.innerText()).replace(/\s+/g, ' ');
            const initialStatus = initialText.match(/Sent for Execution|Released|Executed|Completed|Awaiting Release/i)?.[0];
            if (initialStatus && /Sent for Execution|Released|Executed|Completed/i.test(initialStatus)) {
              observedBatchStatus = initialStatus;
              return 'release-not-needed';
            }

            await batchRow.dblclick();
            const releaseButton = adminPage.getByRole('button', { name: 'Release Payment Batch' });
            await expect(releaseButton).toBeEnabled({ timeout: 15_000 });
            await releaseButton.click();

            const closeButton = adminPage.getByRole('button', { name: 'Close' }).last();
            await expect(closeButton).toBeVisible({ timeout: 20_000 });
            await closeButton.click();

            await adminPage.reload();
            await adminPage.getByPlaceholder('Search batches...').fill(createdBatchNo);
            await adminPage.getByRole('button', { name: 'Apply Filters' }).click();
            const updatedRow = adminPage.locator('table tbody tr')
              .filter({ hasText: createdBatchNo })
              .first();
            await expect(updatedRow).toContainText(/Sent for Execution|Released/i, { timeout: 30_000 });
            const updatedText = (await updatedRow.innerText()).replace(/\s+/g, ' ');
            observedBatchStatus = updatedText.match(/Sent for Execution|Released/i)?.[0] || 'Not captured';
            return 'release-completed';
          }
        );
        if (releaseOutcome === 'release-not-needed') {
          recordValidation(
            'Batch release',
            'Not run',
            'Release action is available only while the generated batch is awaiting release.',
            `No release action taken; observed status was ${observedBatchStatus}. Provider settlement was not verified.`
          );
        } else {
          recordValidation(
            'Batch release',
            'Passed',
            'The explicit release action changes the generated batch to a released/execution state.',
            `Observed batch status: ${observedBatchStatus}. Provider settlement was not verified.`
          );
        }
      } catch (error) {
        recordValidation(
          'Batch release',
          'Failed',
          'The explicit release action changes the generated batch to a released/execution state.',
          'Release failed; see the Playwright error and API diagnostics.'
        );
        throw error;
      }
    }
  } finally {
    for (const context of contexts) await context.close();
    for (const scenario of plannedSteps) {
      if (!recordedSteps.has(scenario)) {
        const expected = scenario === 'Batch release'
          ? 'Release is opt-in and may be intentionally disabled.'
          : 'This workflow milestone is reached only after its prerequisites complete.';
        recordValidation(scenario, 'Not run', expected, 'Not run because an earlier step did not complete.');
      }
    }
    const releaseValidation = validations.find((item) => item.scenario === 'Batch release');
    const finalBusinessStatus = releaseValidation?.status === 'Passed'
      ? `Batch status: ${observedBatchStatus}; provider settlement not verified.`
      : releaseValidation?.status === 'Not run'
        ? 'Pre-release execution; batch release not run.'
        : 'Workflow incomplete; no settlement outcome established.';
    const testData: TestDataMetadata = {
      clientSupplierReference: `${E2E_CLIENT_NAME} / ${E2E_SUPPLIER_NAME}`,
      invoiceReference: invoiceNumber,
      applicationRecordId: createdInvoiceId,
      currency: setupCurrency || undefined,
      approvalConfiguration: 'Approver 1 + Approver 2 + Budget Holder',
      finalBusinessStatus,
      additionalParameters: {
        executionScope: releaseOptIn ? 'Explicit release opt-in' : 'Pre-release only',
        paymentRelease: releaseOptIn ? 'Opted in' : 'Not run',
        batchReference: createdBatchNo || 'Not captured',
      },
    };
    await attachTestData(testInfo, testData);
    await attachBusinessValidations(testInfo, validations);
  }
});
