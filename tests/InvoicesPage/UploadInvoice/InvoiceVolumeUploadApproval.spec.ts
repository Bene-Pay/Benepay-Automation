import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page, type Request, type Response, type TestInfo } from '@playwright/test';
import {
  BASE_URL,
  BASE_URLS,
  ENVIRONMENT,
  INVOICE_VOLUME_CLIENT_NAME,
  INVOICE_VOLUME_CURRENCY,
  INVOICE_VOLUME_GL_LABEL,
  INVOICE_VOLUME_SUPPLIER_NAME,
  INVOICE_VOLUME_TAX_TYPE,
} from '../../utils/config.js';
import {
  buildInvoiceLineItems,
  generateInvoicePdf,
  type InvoiceLineItem,
} from '../../utils/generateInvoicePdf.js';
import {
  ApiDiagnosticsCollector,
  attachBusinessValidations,
  attachReportMetadata,
  attachTestData,
} from '../../utils/reportingMetadata.js';
import {
  chooseAvailableOption,
  selectUploadInvoiceClientAndCurrency,
  selectUploadInvoiceSupplier,
  type InvoiceSetup,
} from '../../utils/invoiceTestData.js';
import { injectRoleAuth, readRoleAuth } from '../../utils/roleAuth.js';

test('uploads and approves an invoice with 31 service line items', async ({ browser }, testInfo) => {
  test.setTimeout(process.env.UAT_INVOICE_VOLUME_DEMO_PAUSE === '1' ? 0 : 240_000);
  assertExecutionPrerequisites();
  await attachReportMetadata(testInfo, {
    testCaseId: 'INV-UAT-VOL-031',
    module: 'Invoices / Upload Invoice',
    scenario: 'Upload an invoice PDF with 31 service lines and validate extraction and approval workflow.',
    preconditions: 'Approved UAT role authentication and explicitly configured invoice business data.',
  });

  const invoiceNumber = `PW-31-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const lineItemOptions = {
    lineItemCount: 31,
    quantity: 1,
    unitPrice: 10,
    descriptionLength: 48,
  };
  const expectedItems = buildInvoiceLineItems(lineItemOptions);
  const expectedTotal = roundMoney(expectedItems.reduce((sum, item) => sum + item.lineTotal, 0));
  const { filePath } = await generateInvoicePdf({
    ...lineItemOptions,
    invoiceNumber,
    currency: INVOICE_VOLUME_CURRENCY,
    clientName: INVOICE_VOLUME_CLIENT_NAME,
    supplierName: INVOICE_VOLUME_SUPPLIER_NAME,
    outputDir: path.resolve('test-results', 'invoice-volume-pdfs'),
  });

  const adminContext = await browser.newContext();
  const approverContext = await browser.newContext();
  const adminPage = await adminContext.newPage();
  const approverPage = await approverContext.newPage();
  const apiDiagnostics = new ApiDiagnosticsCollector(testInfo);
  apiDiagnostics.watchPage(adminPage);
  apiDiagnostics.watchPage(approverPage);
  let invoiceId: string | number | undefined;
  let invoiceStatusBeforeApproval: string | undefined;
  let invoiceStatusAfterApproval: string | undefined;
  let ocrLineItemCount: number | undefined;
  let ocrTotal: number | undefined;
  let awaitingPaymentListed = false;
  let persistedLineItemCount: number | undefined;
  let persistedTotal: number | undefined;
  let clientListResponsePromise: Promise<Response> | undefined;
  const uploadNetworkEvents: string[] = [];
  let lineItemsTable = adminPage.locator('table').filter({
    has: adminPage.getByRole('columnheader', { name: 'Description' }),
  }).first();

  try {
    await test.step('Authentication', async () => {
      apiDiagnostics.setStep('Authentication');
      readRoleAuth('admin');
      readRoleAuth('approver');
      await injectRoleAuth(adminPage, 'admin');
      clientListResponsePromise = adminPage.waitForResponse(
        (response) => response.url().includes('/v1/clientList'),
        { timeout: 60_000 }
      );
      await adminPage.goto(appUrl('/client-debtors'));
      await adminPage.waitForURL(/\/client-debtors(?:[/?#]|$)/, { timeout: 30_000 });
    });

    await test.step('PDF generation', async () => {
      apiDiagnostics.setStep('PDF generation');
      expect(fs.existsSync(filePath), 'Generated PDF must exist before upload.').toBeTruthy();
      expect(expectedItems).toHaveLength(31);
    });

    const setup = await test.step(`Verify ${ENVIRONMENT} client, supplier and approval configuration`, async () => {
      apiDiagnostics.setStep('Client, supplier and approval preflight');
      await adminPage.goto(appUrl('/invoices/new'));
      if (new URL(adminPage.url()).origin !== new URL(BASE_URL).origin) {
        throw new Error(`The browser was redirected away from the configured ${ENVIRONMENT} application URL.`);
      }
      if (!clientListResponsePromise) {
        throw new Error('Authenticated client-list response was not registered before application navigation.');
      }
      const clientListResponse = await clientListResponsePromise;
      expect(clientListResponse.ok(), `Could not load clients from the ${ENVIRONMENT} application.`).toBeTruthy();
      const apiBaseUrl = clientListResponse.url().replace(/\/v1\/clientList(?:\?.*)?$/, '');
      if (new URL(apiBaseUrl).protocol !== 'https:') {
        throw new Error(`The ${ENVIRONMENT} application returned a non-HTTPS API endpoint.`);
      }
      const requestHeaders = await clientListResponse.request().allHeaders();
      const authorization = requestHeaders.authorization;
      if (!authorization) {
        throw new Error('Authenticated client-list request has no authorization header.');
      }
      const headers = { Authorization: authorization };
      const clients = unwrapData<Client[]>(await clientListResponse.json());
      if (!Array.isArray(clients)) {
        throw new Error(`The ${ENVIRONMENT} client-list API returned an unexpected response shape.`);
      }
      const matchingClients = clients.filter(
        (entry) => normalizeName(entry.clientName) === normalizeName(INVOICE_VOLUME_CLIENT_NAME)
      );
      if (matchingClients.length !== 1) {
        throw new Error(
          matchingClients.length === 0
            ? `The explicitly configured ${ENVIRONMENT} test client is not available to the admin account.`
            : `The configured ${ENVIRONMENT} test client name matches multiple admin-accessible clients.`
        );
      }
      const client = matchingClients[0];

      const [clientResponse, supplierResponse, setupResponse] = await Promise.all([
        apiDiagnostics.requestDirect({
          method: 'GET', url: `${apiBaseUrl}/v1/clients/${client.clientId}`,
          step: 'Client, supplier and approval preflight', requestData: { clientId: client.clientId },
          send: () => adminPage.request.get(`${apiBaseUrl}/v1/clients/${client.clientId}`, { headers }),
        }),
        apiDiagnostics.requestDirect({
          method: 'GET', url: `${apiBaseUrl}/v1/supplierList/${client.clientId}`,
          step: 'Client, supplier and approval preflight', requestData: { clientId: client.clientId },
          send: () => adminPage.request.get(`${apiBaseUrl}/v1/supplierList/${client.clientId}`, { headers }),
        }),
        apiDiagnostics.requestDirect({
          method: 'GET', url: `${apiBaseUrl}/v1/approval-setup`,
          step: 'Client, supplier and approval preflight',
          send: () => adminPage.request.get(`${apiBaseUrl}/v1/approval-setup`, { headers }),
        }),
      ]);
      if (!clientResponse.ok() || !supplierResponse.ok() || !setupResponse.ok()) {
        throw new Error(
          `Could not verify the selected ${ENVIRONMENT} client, supplier and approval configuration via application APIs.`
        );
      }

      const clientDetails = unwrapData<ClientDetails>(await clientResponse.json());
      const suppliers = unwrapData<Supplier[]>(await supplierResponse.json());
      const supplier = suppliers.find((entry) => entry.supplierName === INVOICE_VOLUME_SUPPLIER_NAME);
      if (!supplier) {
        throw new Error(`The explicitly configured supplier is not available for the selected ${ENVIRONMENT} test client.`);
      }

      const accountsUrl = `${apiBaseUrl}/v1/suppliers/${supplier.supplierId}/bank-accounts`;
      const accountsResponse = await apiDiagnostics.requestDirect({
        method: 'GET', url: accountsUrl,
        step: 'Supplier account and currency preflight',
        requestData: { supplierId: supplier.supplierId },
        send: () => adminPage.request.get(accountsUrl, { headers }),
      });
      if (!accountsResponse.ok()) {
        throw new Error(`Could not verify supplier accounts for the selected ${ENVIRONMENT} test data.`);
      }
      const accounts = unwrapData<SupplierAccount[]>(await accountsResponse.json());
      const hasInvoiceCurrencyAccount = accounts.some(
        (account) =>
          (account.activeStatus === undefined || account.activeStatus === 1) &&
          account.defaultCurrency?.toUpperCase() === INVOICE_VOLUME_CURRENCY.toUpperCase()
      );
      if (!hasInvoiceCurrencyAccount) {
        throw new Error(
          `The selected supplier has no active ${INVOICE_VOLUME_CURRENCY} account for this invoice test.`
        );
      }

      const glEntries = clientDetails.coaEntries || [];
      const glEntry = glEntries.find((entry) =>
        entry.activeStatus === 1 &&
        (entry.glCode === INVOICE_VOLUME_GL_LABEL ||
          entry.coaShortName === INVOICE_VOLUME_GL_LABEL ||
          `${entry.glCode} - ${entry.coaShortName}` === INVOICE_VOLUME_GL_LABEL)
      );
      if (!glEntry) {
        throw new Error(`The configured invoice GL label is not active for the selected ${ENVIRONMENT} client.`);
      }

      const setups = unwrapData<ApprovalSetup[]>(await setupResponse.json());
      const activeInvoiceSetups = setups.filter(
        (entry) => Number(entry.clientId) === Number(client.clientId) &&
          entry.referenceType === '2' && entry.activeStatus === 1
      );
      const approvalSetup = activeInvoiceSetups.find((entry) => entry.actionType === 1);
      const verificationSetups = activeInvoiceSetups.filter((entry) => entry.actionType === 2);
      if (!approvalSetup || approvalSetup.approvalEyes !== 4) {
        throw new Error(
          `The selected ${ENVIRONMENT} client must have an active invoice approval setup for single-level approval (approvalEyes = 4).`
        );
      }
      if (verificationSetups.some((entry) => entry.approvalEyes !== 0)) {
        throw new Error(
          `The selected ${ENVIRONMENT} client requires invoice verification; this test only supports direct single-level approval.`
        );
      }

      const setupData: InvoiceSetup = {
        client: { clientId: client.clientId, clientName: client.clientName },
        currency: INVOICE_VOLUME_CURRENCY,
        supplierId: supplier.supplierId,
        supplierName: supplier.supplierName,
      };
      return { setup: setupData, apiBaseUrl, headers };
    });

    await test.step('Verify approver access before invoice creation', async () => {
      apiDiagnostics.setStep('Approver client access preflight');
      await injectRoleAuth(approverPage, 'approver');
      const approverClientListPromise = approverPage.waitForResponse(
        (response) => response.url().includes('/v1/clientList'),
        { timeout: 60_000 }
      );
      await approverPage.goto(appUrl('/client-debtors'));
      const approverClientsResponse = await approverClientListPromise;
      if (!approverClientsResponse.ok()) {
        throw new Error(`Could not verify the approver account can access the selected ${ENVIRONMENT} client.`);
      }
      const approverClients = unwrapData<Client[]>(await approverClientsResponse.json());
      const approverCanAccessClient = approverClients.some(
        (client) => Number(client.clientId) === Number(setup.setup.client.clientId)
      );
      expect(
        approverCanAccessClient,
        `The approver must have access to the selected ${ENVIRONMENT} client before any invoice is created.`
      ).toBeTruthy();
    });

    await test.step('Invoice upload', async () => {
      apiDiagnostics.setStep('Invoice upload');
      const recordPostRequest = (request: Request) => {
        if (request.method() === 'POST') {
          uploadNetworkEvents.push(`POST ${new URL(request.url()).pathname}`);
        }
      };
      const recordPostResponse = (response: Response) => {
        if (response.request().method() === 'POST') {
          uploadNetworkEvents.push(
            `POST ${new URL(response.url()).pathname} returned ${response.status()}`
          );
        }
      };
      const recordFailedRequest = (request: Request) => {
        if (request.method() === 'POST') {
          uploadNetworkEvents.push(
            `POST ${new URL(request.url()).pathname} failed: ${request.failure()?.errorText || 'unknown'}`
          );
        }
      };
      adminPage.on('request', recordPostRequest);
      adminPage.on('response', recordPostResponse);
      adminPage.on('requestfailed', recordFailedRequest);
      try {
        const uploadResponsePromise = adminPage.waitForResponse(
          (response) => response.url().includes('/v1/ocr/upload') &&
            response.request().method() === 'POST',
          { timeout: 90_000 }
        );
        await adminPage.locator('input[type="file"]').setInputFiles(filePath);
        const uploadResponse = await uploadResponsePromise;
        if (!uploadResponse.ok()) {
          throw new Error(`Invoice OCR upload failed with HTTP ${uploadResponse.status()}.`);
        }
        const uploadResult = unwrapData<OcrUploadResult>(await uploadResponse.json());
        if (uploadResult.status === 'ACCEPTED_ASYNC') {
          await expect(adminPage.getByText(/initiated for deep processing|currently under processing/i))
            .toBeVisible({ timeout: 15_000 });
        }
        if (uploadResult.status === 'FAILED_ASYNC' || uploadResult.success === false) {
          throw new Error(`The ${ENVIRONMENT} application did not successfully process the uploaded invoice.`);
        }
        await expect(adminPage.getByRole('heading', { name: /Invoice Information/i }))
          .toBeVisible({ timeout: 90_000 });
      } finally {
        adminPage.off('request', recordPostRequest);
        adminPage.off('response', recordPostResponse);
        adminPage.off('requestfailed', recordFailedRequest);
        console.log(
          `Invoice upload POST diagnostics: ${uploadNetworkEvents.join(' | ') || 'no POST request observed'}`
        );
      }
    });

    await test.step('OCR validation', async () => {
      apiDiagnostics.setStep('OCR extraction and business-field validation');
      await selectUploadInvoiceClientAndCurrency(adminPage, setup.setup);
      await selectUploadInvoiceSupplier(adminPage, setup.setup);
      const accountCombobox = adminPage
        .getByRole('textbox', { name: 'Supplier Address' })
        .locator('xpath=preceding::button[@role="combobox"][1]');
      await expect(accountCombobox, 'The supplier-account selector must be available after supplier selection.')
        .toBeVisible({ timeout: 15_000 });
      await expect(accountCombobox, 'The supplier-account selector must be enabled.')
        .toBeEnabled({ timeout: 15_000 });
      await chooseAvailableOption(
        adminPage,
        accountCombobox,
        new RegExp(`\\b${escapeRegExp(INVOICE_VOLUME_CURRENCY)}\\b`, 'i')
      );

      const glCombobox = adminPage.getByRole('combobox').filter({ hasText: /Select GL code/i }).first();
      if (await glCombobox.isVisible()) {
        await chooseAvailableOption(
          adminPage,
          glCombobox,
          new RegExp(escapeRegExp(INVOICE_VOLUME_GL_LABEL), 'i')
        );
      }
      const applyGl = adminPage.getByRole('checkbox', { name: /Apply same GL code for all line items/i });
      if (await applyGl.isVisible() && !(await applyGl.isChecked())) await applyGl.check();

      const lineItemRows = lineItemsTable.locator('tbody tr');
      await expect(lineItemRows, 'OCR must produce every expected line before accounting fields are selected.')
        .toHaveCount(expectedItems.length);
      const lineItemHeaders = await lineItemsTable.locator('thead th').allTextContents();
      const taxColumnIndex = lineItemHeaders.findIndex(
        (header) => header.replace(/\*/g, '').trim().toLowerCase() === 'tax type'
      );
      if (taxColumnIndex < 0) throw new Error('Could not identify the line-item Tax Type column.');

      const expectedTax = new RegExp(`^${escapeRegExp(INVOICE_VOLUME_TAX_TYPE)}$`, 'i');
      const selectTaxForLine = async (lineIndex: number) => {
        const taxCombobox = lineItemRows.nth(lineIndex).locator('td').nth(taxColumnIndex)
          .getByRole('combobox');
        await expect(taxCombobox, `Tax Type selector for line ${lineIndex + 1} must be available.`)
          .toBeVisible();
        await taxCombobox.click();
        const taxOption = adminPage.getByRole('option', { name: expectedTax });
        await expect(taxOption, `The configured Tax Type must be available for line ${lineIndex + 1}.`)
          .toHaveCount(1, { timeout: 15_000 });
        await taxOption.click();
      };

      await selectTaxForLine(0);
      const applyTax = adminPage.getByRole('checkbox', { name: /Apply same .* for all line items/i });
      if (await applyTax.isVisible() && !(await applyTax.isChecked())) await applyTax.check();
      for (let lineIndex = 0; lineIndex < expectedItems.length; lineIndex += 1) {
        const taxCell = lineItemRows.nth(lineIndex).locator('td').nth(taxColumnIndex);
        const selectedTax = (await taxCell.innerText()).trim();
        if (!expectedTax.test(selectedTax)) await selectTaxForLine(lineIndex);
        expect((await taxCell.innerText()).trim(), `Line ${lineIndex + 1} Tax Type`)
          .toMatch(expectedTax);
      }

      const invoiceNumberInput = adminPage.getByRole('textbox', { name: /Supplier Invoice Number/i });
      await invoiceNumberInput.fill(invoiceNumber);
      const extraction = await assertInvoiceLines(adminPage, lineItemsTable, expectedItems, expectedTotal);
      ocrLineItemCount = extraction.lineItemCount;
      ocrTotal = extraction.total;
    });

    if (process.env.UAT_INVOICE_VOLUME_DEMO_PAUSE === '1') {
      await test.step('Save the UAT demonstration invoice as Draft', async () => {
        apiDiagnostics.setStep('Save invoice as Draft');
        const saveDraftButton = adminPage.getByRole('button', { name: /^Save as Draft$/i }).first();
        await expect(saveDraftButton, 'The demonstration invoice must be saveable as a Draft.')
          .toBeEnabled();
        await saveDraftButton.click();
        await expect(adminPage.getByRole('button', { name: 'Refresh' }))
          .toBeVisible({ timeout: 15_000 });

        const invoiceNumberFilter = adminPage.getByPlaceholder('Supplier Reference Number');
        await expect(invoiceNumberFilter, 'The saved Draft must be searchable by invoice number.')
          .toBeVisible();
        await invoiceNumberFilter.fill(invoiceNumber);
        await adminPage.getByRole('button', { name: 'Apply Filters' }).click();
        const draftRow = adminPage.locator('table tbody tr').filter({ hasText: invoiceNumber });
        await expect(draftRow, 'The saved Draft must appear exactly once in the invoice list.')
          .toHaveCount(1, { timeout: 30_000 });
        await expect(draftRow).toContainText(/Draft/i);
        await draftRow.dblclick();
      });

      await test.step('UAT demonstration pause before invoice submission', async () => {
        apiDiagnostics.setStep('Demonstration pause before Submit');
        const submitButton = adminPage.getByRole('button', { name: /^Submit$/i }).first();
        await expect(submitButton, 'The invoice submission screen must be visible for the demonstration.')
          .toBeVisible();
        await testInfo.attach('invoice-volume-demo-state.json', {
          body: Buffer.from(JSON.stringify({
            environment: ENVIRONMENT,
            draftSaved: true,
            pausedBeforeSubmission: true,
            submitButtonCount: await adminPage.getByRole('button', { name: /^Submit$/i }).count(),
            submitButtonEnabled: await submitButton.isEnabled(),
          }, null, 2)),
          contentType: 'application/json',
        });
        await adminPage.pause();
      });
      throw new Error(
        'UAT demonstration paused on a saved Draft before submission; this is not a completed end-to-end regression.'
      );
    }

    await test.step('Invoice submission', async () => {
      apiDiagnostics.setStep('Invoice submission');
      const accountingSystemValidationPromise = adminPage.waitForResponse(
        (response) => new URL(response.url()).pathname.endsWith(
          '/v1/invoices/validateAccountingSystemDuplicate'
        ) && response.request().method() === 'POST',
        { timeout: 15_000 }
      );
      const createResponsePromise = adminPage.waitForResponse(
        (response) => new URL(response.url()).pathname.replace(/\/+$/, '').endsWith('/v1/invoices') &&
          response.request().method() === 'POST',
        { timeout: 45_000 }
      );
      const submitResponsePromise = Promise.race([
        accountingSystemValidationPromise.then((response) => ({ kind: 'accounting-validation' as const, response })),
        createResponsePromise.then((response) => ({ kind: 'invoice-created' as const, response })),
      ]);
      await adminPage.getByRole('button', { name: /^Submit$/i }).first().click();
      const firstResponse = await submitResponsePromise;
      if (firstResponse.kind === 'accounting-validation') {
        const validationData = asRecord(await firstResponse.response.json());
        const validationResult = asRecord(validationData.data);
        const messageValue = validationResult.message ?? validationData.message;
        const validationMessage = typeof messageValue === 'string' ? messageValue : '';
        if (
          !firstResponse.response.ok() ||
          validationResult.success === false ||
          validationData.success === false ||
          /accounting system not available for this client/i.test(validationMessage)
        ) {
          throw new Error(
            `Invoice submission blocked by accounting-system validation${validationMessage ? `: ${validationMessage}` : '.'}`
          );
        }
      }
      const createResponse = firstResponse.kind === 'invoice-created'
        ? firstResponse.response
        : await createResponsePromise;
      if (!createResponse.ok()) {
        throw new Error(`Invoice submission failed with HTTP ${createResponse.status()}.`);
      }
      const responseData = unwrapData<Record<string, unknown>>(await createResponse.json());
      invoiceId = readInvoiceId(responseData);
      invoiceStatusBeforeApproval = String(responseData.invoiceStatus ?? '');
      expect(
        normalizeInvoiceNumber(responseData.invoiceNo ?? responseData.intInvoiceNo ?? invoiceNumber),
        'Submitted response must preserve the unique supplier invoice number.'
      ).toBe(normalizeInvoiceNumber(invoiceNumber));
      expect(invoiceStatusBeforeApproval).toMatch(/PEND_APP|PEND_VER/);
      if (responseData.invoiceStatus === 'PEND_VER') {
        throw new Error(
          `${ENVIRONMENT} routed this invoice to verification, not the configured single approval step.`
        );
      }
      await expect(adminPage).toHaveURL(/\/invoices(?:\?.*)?$/);
    });

    await test.step('Approval', async () => {
      apiDiagnostics.setStep('Approval');
      await approverPage.goto(appUrl('/approvals'));
      await expect(approverPage.getByRole('heading', { name: /Approval Management/i })).toBeVisible({
        timeout: 30_000,
      });
      const invoiceSection = getApprovalSection(approverPage);
      const pendingRow = invoiceSection.locator('tbody tr')
        .filter({ hasText: invoiceNumber })
        .filter({ has: approverPage.getByText(/Pending Approval/i) });
      await expect(pendingRow, 'The approver must see exactly the submitted invoice as pending approval.')
        .toHaveCount(1, { timeout: 30_000 });
      await expect(pendingRow.getByRole('button', { name: /^Approve$/i })).toBeEnabled();
      await pendingRow.getByRole('button', { name: /^Approve$/i }).click();

      const dialog = approverPage.getByRole('dialog');
      const confirmButton = dialog.getByRole('button', { name: /Confirm Approval|Approve \d+ Item/i });
      const saveAndApprove = approverPage.getByRole('button', { name: /Save and Approve/i });
      await expect(confirmButton.or(saveAndApprove)).toBeVisible({ timeout: 15_000 });
      if (await saveAndApprove.isVisible()) {
        await saveAndApprove.click();
      } else {
        await confirmButton.click();
      }
      await expect(approverPage.getByText(/approved|success/i).first()).toBeVisible({ timeout: 30_000 });
    });

    await test.step('Final status verification', async () => {
      apiDiagnostics.setStep('Final status verification');
      const adminToken = await adminPage.evaluate(() => sessionStorage.getItem('clientJwt'));
      if (!adminToken) throw new Error('Admin session token is no longer available for invoice verification.');
      let invoiceDetails: InvoiceDetails | undefined;
      if (invoiceId !== undefined) {
        const detailUrl = `${setup.apiBaseUrl}/v1/invoices/${encodeURIComponent(String(invoiceId))}`;
        const detailResponse = await apiDiagnostics.requestDirect({
          method: 'GET', url: detailUrl, step: 'Final status verification', requestData: { invoiceId },
          send: () => adminPage.request.get(
            detailUrl,
            { headers: { Authorization: `Bearer ${adminToken}` } }
          ),
        });
        if (detailResponse.ok()) {
          invoiceDetails = unwrapData<InvoiceDetails>(await detailResponse.json());
        }
      }
      if (invoiceDetails) {
        expect(normalizeInvoiceNumber(invoiceDetails.invoiceNo ?? invoiceDetails.intInvoiceNo ?? ''))
          .toBe(normalizeInvoiceNumber(invoiceNumber));
        expect(invoiceDetails.invoiceStatus).toBe('SUBMITTED');
        invoiceStatusAfterApproval = invoiceDetails.invoiceStatus;
      }
      await adminPage.goto(appUrl('/invoices'));
      await adminPage.getByText('Awaiting Payment', { exact: false }).first().click();
      const invoiceRow = adminPage.locator('tbody tr').filter({ hasText: invoiceNumber });
      await expect(invoiceRow, 'The exact submitted invoice should be listed under Awaiting Payment.')
        .toHaveCount(1, { timeout: 30_000 });
      awaitingPaymentListed = true;
    });

    await test.step('Persisted data validation', async () => {
      apiDiagnostics.setStep('Persisted data validation');
      if (invoiceId === undefined) {
        throw new Error(
          'The create response did not include an invoice ID; persisted line items cannot be verified through the invoice detail API.'
        );
      }
      const adminToken = await adminPage.evaluate(() => sessionStorage.getItem('clientJwt'));
      if (!adminToken) throw new Error('Admin session token is not available for persisted data validation.');
      const detailUrl = `${setup.apiBaseUrl}/v1/invoices/${encodeURIComponent(String(invoiceId))}`;
      const detailResponse = await apiDiagnostics.requestDirect({
        method: 'GET', url: detailUrl, step: 'Persisted data validation', requestData: { invoiceId },
        send: () => adminPage.request.get(
          detailUrl,
          { headers: { Authorization: `Bearer ${adminToken}` } }
        ),
      });
      expect(detailResponse.ok(), 'Could not reload the submitted invoice from the application API.').toBeTruthy();
      const details = unwrapData<InvoiceDetails>(await detailResponse.json());
      expect(normalizeInvoiceNumber(details.invoiceNo ?? details.intInvoiceNo ?? ''))
        .toBe(normalizeInvoiceNumber(invoiceNumber));
      expect(details.invoiceStatus).toBe('SUBMITTED');
      const persistedItems = details.lineItems || [];
      expect(persistedItems, 'Persisted invoice must contain all 31 line items.').toHaveLength(31);
      assertExpectedData(persistedItems, expectedItems);
      persistedLineItemCount = persistedItems.length;
      persistedTotal = roundMoney(Number(details.totalAmount));
      invoiceStatusAfterApproval = details.invoiceStatus;
      expect(persistedTotal, 'Persisted invoice total must match generated total.')
        .toBe(expectedTotal);
    });

    await test.step('Attach sanitized execution summary', async () => {
      await testInfo.attach('invoice-volume-summary.json', {
        body: Buffer.from(JSON.stringify({
          environment: ENVIRONMENT,
          invoiceNumber: maskReference(invoiceNumber),
          invoiceId: invoiceId === undefined ? 'Not captured' : maskReference(String(invoiceId)),
          expectedLineItemCount: expectedItems.length,
          ocrLineItemCount,
          expectedTotal: 'Masked',
          ocrTotal: ocrTotal === undefined ? 'Not captured' : 'Masked',
          invoiceStatusBeforeApproval,
          invoiceStatusAfterApproval,
          awaitingPaymentListed,
          persistedLineItemCount,
          persistedTotal: persistedTotal === undefined ? 'Not captured' : 'Masked',
        }, null, 2)),
        contentType: 'application/json',
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/accounting system not available for this client/i.test(message)) {
      await attachBusinessValidations(testInfo, [{
        scenario: 'Submit invoice with configured UAT client',
        businessRule: 'Not captured in application specifications.',
        acceptanceCriteria: 'Not captured.',
        expectedBehaviour: 'Not captured; submission was blocked by the application.',
        actualBehaviour: message,
        status: 'blocked',
        businessImpact: 'Invoice remains in Draft and cannot proceed to approval.',
        dependency: 'Accounting-system dependency suspected; underlying cause not confirmed.',
        remarks: 'HTTP 200 from validateAccountingSystemDuplicate; no final invoice creation request observed.',
        failureCategory: 'dependency issue - suspected, unconfirmed',
      }]);
    }
    await attachSanitizedFailure(
      testInfo,
      lineItemsTable,
      expectedItems,
      invoiceNumber,
      error,
      uploadNetworkEvents
    );
    throw error;
  } finally {
    await apiDiagnostics.flush();
    const invoiceDates = getTestInvoiceDates();
    await attachTestData(testInfo, {
      clientSupplierReference: `Configured ${ENVIRONMENT} client and supplier (masked in shared report)`,
      invoiceReference: maskReference(invoiceNumber),
      applicationRecordId: invoiceId === undefined ? undefined : maskReference(String(invoiceId)),
      currency: INVOICE_VOLUME_CURRENCY,
      amount: 'Masked',
      lineItemCount: expectedItems.length,
      invoiceDate: invoiceDates.invoiceDate,
      dueDate: invoiceDates.dueDate,
      approvalConfiguration: 'Single-level invoice approval (approvalEyes=4)',
      finalBusinessStatus: invoiceStatusAfterApproval || invoiceStatusBeforeApproval || 'Draft / not submitted',
    });
    await Promise.all([adminContext.close(), approverContext.close()]);
  }
});

function getTestInvoiceDates(): { invoiceDate: string; dueDate: string } {
  const invoiceDate = new Date();
  const dueDate = new Date(invoiceDate);
  dueDate.setDate(dueDate.getDate() + 30);
  return { invoiceDate: formatDate(invoiceDate), dueDate: formatDate(dueDate) };
}

function formatDate(value: Date): string {
  const day = String(value.getDate()).padStart(2, '0');
  const month = String(value.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${value.getFullYear()}`;
}

function maskReference(value: string): string {
  return value.length <= 4 ? '***' : `***${value.slice(-4)}`;
}

async function assertInvoiceLines(
  page: Page,
  table: ReturnType<Page['locator']>,
  expected: InvoiceLineItem[],
  expectedTotal: number
): Promise<{ lineItemCount: number; total: number }> {
  const rows = table.locator('tbody tr');
  await expect(rows, 'OCR must produce exactly 31 accounting line items.').toHaveCount(expected.length);
  const headers = await table.locator('thead th').allTextContents();
  const totalColumn = headers.findIndex((header) => header.trim().toLowerCase() === 'total');
  if (totalColumn < 0) throw new Error('Could not identify the line-item Total column.');

  const actualItems: InvoiceLineItem[] = [];
  for (let index = 0; index < expected.length; index += 1) {
    const row = rows.nth(index);
    const inputs = row.locator('input');
    const description = await inputs.nth(0).inputValue();
    const quantity = parseAmount(await inputs.nth(1).inputValue());
    const unitPrice = parseAmount(await inputs.nth(2).inputValue());
    const lineTotal = parseAmount(await row.locator('td').nth(totalColumn).innerText());
    actualItems.push({ description, quantity, unitPrice, lineTotal });
  }
  assertExpectedData(actualItems, expected);

  const totalText = await page.getByText('Total Amount:', { exact: true }).locator('..').innerText();
  const total = parseAmount(totalText);
  expect(total, 'Invoice Total Amount must match the generated PDF total.').toBe(expectedTotal);
  return { lineItemCount: actualItems.length, total };
}

function assertExpectedData(actual: InvoiceLineItem[], expected: InvoiceLineItem[]): void {
  expect(actual).toHaveLength(expected.length);
  for (let index = 0; index < expected.length; index += 1) {
    expect(actual[index].description, `Line ${index + 1} description`).toBe(expected[index].description);
    expect(actual[index].quantity, `Line ${index + 1} quantity`).toBe(expected[index].quantity);
    expect(actual[index].unitPrice, `Line ${index + 1} unit price`).toBe(expected[index].unitPrice);
    expect(actual[index].lineTotal, `Line ${index + 1} total`).toBe(expected[index].lineTotal);
  }
}

function assertExecutionPrerequisites(): void {
  if (ENVIRONMENT !== 'DEV' && ENVIRONMENT !== 'UAT') {
    throw new Error('This invoice regression supports only the configured DEV or UAT environments.');
  }
  const selectedBaseUrl = BASE_URLS[ENVIRONMENT];
  if (!BASE_URL || BASE_URL !== selectedBaseUrl || !/^https:\/\//i.test(BASE_URL)) {
    throw new Error(`The selected ${ENVIRONMENT} environment has no matching application URL.`);
  }
  const otherEnvironmentUrl = ENVIRONMENT === 'DEV' ? BASE_URLS.UAT : BASE_URLS.DEV;
  if (otherEnvironmentUrl && normalizeUrl(BASE_URL) === normalizeUrl(otherEnvironmentUrl)) {
    throw new Error(`The ${ENVIRONMENT} URL must not match the other configured environment URL.`);
  }
  if (process.env.UAT_INVOICE_VOLUME_DEMO_PAUSE === '1' && ENVIRONMENT !== 'UAT') {
    throw new Error('The invoice-volume demonstration pause is available only in UAT.');
  }
  if (
    !INVOICE_VOLUME_CLIENT_NAME.trim() ||
    !INVOICE_VOLUME_SUPPLIER_NAME.trim() ||
    !INVOICE_VOLUME_GL_LABEL.trim() ||
    !INVOICE_VOLUME_TAX_TYPE.trim() ||
    !INVOICE_VOLUME_CURRENCY.trim()
  ) {
    throw new Error(
      `Configure the specifically approved ${ENVIRONMENT} invoice client, supplier, GL, tax type and currency before running this test.`
    );
  }
}

function normalizeUrl(value: string): string {
  return new URL(value).toString().replace(/\/+$/, '');
}

function appUrl(route: string): string {
  return new URL(route.replace(/^\/+/, ''), `${BASE_URL.replace(/\/+$/, '')}/`).toString();
}

function getApprovalSection(page: Page) {
  return page.getByRole('heading', { name: /^Invoice(?:\s*\(\d+\))?$/i })
    .locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
}

function unwrapData<T>(value: unknown): T {
  if (value && typeof value === 'object' && 'data' in value) {
    const data = (value as { data: unknown }).data;
    if (data !== undefined && data !== null) return data as T;
  }
  return value as T;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function readInvoiceId(value: Record<string, unknown>): string | number | undefined {
  const candidate = value.invoiceId ?? value.id;
  return typeof candidate === 'string' || typeof candidate === 'number' ? candidate : undefined;
}

function normalizeInvoiceNumber(value: unknown): string {
  return String(value ?? '').trim().toUpperCase();
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function parseAmount(value: string): number {
  const normalized = value.replace(/,/g, '').replace(/[^\d.-]/g, '');
  const amount = Number(normalized);
  if (!Number.isFinite(amount)) throw new Error(`Could not parse a monetary or quantity value from "${value}".`);
  return roundMoney(amount);
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function attachSanitizedFailure(
  testInfo: TestInfo,
  lineItemsTable: ReturnType<Page['locator']>,
  expectedItems: InvoiceLineItem[],
  invoiceNumber: string,
  error: unknown,
  uploadNetworkEvents: string[]
): Promise<void> {
  const summary = {
    invoiceNumber: maskReference(invoiceNumber),
    expectedCount: expectedItems.length,
    expectedTotal: 'Masked',
    error: error instanceof Error ? error.message : 'Unknown test failure',
    uploadNetworkEvents,
  };
  await testInfo.attach('sanitized-invoice-volume-diagnostics.json', {
    body: Buffer.from(JSON.stringify(summary, null, 2)),
    contentType: 'application/json',
  });
  if (!lineItemsTable.page().isClosed() && await lineItemsTable.count()) {
    await testInfo.attach('synthetic-invoice-line-items.png', {
      body: await lineItemsTable.screenshot(),
      contentType: 'image/png',
    });
  }
}

interface Client {
  clientId: number | string;
  clientName: string;
}

interface Supplier {
  supplierId: number | string;
  supplierName: string;
}

interface ClientDetails {
  coaEntries?: Array<{
    activeStatus: number;
    glCode?: string;
    coaShortName?: string;
  }>;
}

interface SupplierAccount {
  activeStatus?: number;
  defaultCurrency?: string;
}

interface ApprovalSetup {
  clientId: number | string;
  referenceType: string;
  actionType: number;
  activeStatus: number;
  approvalEyes: number;
}

interface OcrUploadResult {
  success?: boolean;
  status?: string;
}

interface InvoiceDetails {
  invoiceId?: number;
  invoiceNo?: string;
  intInvoiceNo?: string;
  invoiceStatus?: string;
  totalAmount?: number;
  lineItems?: InvoiceLineItem[];
}
