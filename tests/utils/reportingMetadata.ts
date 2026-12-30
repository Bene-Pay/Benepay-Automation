import type { APIResponse, Page, Request, Response, TestInfo } from '@playwright/test';

const API_PREFIX = '/v1/';
const MAX_DIAGNOSTICS = 200;
const MAX_RESPONSE_BYTES = 24_000;

export interface BusinessValidationMetadata {
  expected?: boolean;
  reference?: string;
  scenario?: string;
  businessRule?: string;
  acceptanceCriteria?: string;
  expectedBehaviour?: string;
  actualBehaviour?: string;
  status?: string;
  businessImpact?: string;
  dependency?: string;
  remarks?: string;
  failureCategory?: string;
}

export interface TestDataMetadata {
  clientSupplierReference?: string;
  invoiceReference?: string;
  applicationRecordId?: string | number;
  currency?: string;
  amount?: number | string;
  lineItemCount?: number;
  invoiceDate?: string;
  dueDate?: string;
  approvalConfiguration?: string;
  finalBusinessStatus?: string;
  additionalParameters?: Record<string, unknown>;
}

export interface TestReportMetadata {
  testCaseId?: string;
  ticketId?: string;
  module?: string;
  scenario?: string;
  preconditions?: string;
  expectedResult?: string;
}

export async function attachReportMetadata(
  testInfo: TestInfo,
  metadata: TestReportMetadata
): Promise<void> {
  testInfo.annotations.push(
    ...Object.entries(metadata)
      .filter(([, value]) => value !== undefined)
      .map(([type, value]) => ({ type, description: sanitizeText(String(value)) }))
  );
  await attachJson(testInfo, 'benepay-test-metadata.json', metadata);
}

export async function attachBusinessValidations(
  testInfo: TestInfo,
  validations: BusinessValidationMetadata[]
): Promise<void> {
  await attachJson(testInfo, 'benepay-business-validations.json', validations);
}

export async function attachTestData(
  testInfo: TestInfo,
  data: TestDataMetadata
): Promise<void> {
  await attachJson(testInfo, 'benepay-test-data.json', data);
}

export class ApiDiagnosticsCollector {
  private readonly diagnostics: Record<string, unknown>[] = [];
  private readonly pending = new Set<Promise<void>>();
  private readonly watchedPages = new WeakSet<Page>();
  private readonly expectedResponses: Array<{
    method: string;
    endpointIncludes: string;
    status: number;
    operation?: string;
    description: string;
  }> = [];
  private currentStep = 'Page activity';
  private stopped = false;

  constructor(private readonly testInfo: TestInfo) {}

  setStep(step: string): void {
    this.currentStep = sanitizeText(step);
  }

  expectResponse(expectation: {
    method: string;
    endpointIncludes: string;
    status: number;
    operation?: string;
    description: string;
  }): void {
    this.expectedResponses.push({
      ...expectation,
      method: expectation.method.toUpperCase(),
      endpointIncludes: sanitizeText(expectation.endpointIncludes),
      description: sanitizeText(expectation.description),
    });
  }

  watchPage(page: Page): void {
    if (this.watchedPages.has(page)) return;
    this.watchedPages.add(page);
    page.on('request', (request) => this.onRequest(request));
    page.on('response', (response) => this.onResponse(response));
    page.on('requestfailed', (request) => this.onRequestFailed(request));
  }

  async recordDirectResponse(options: {
    method: string;
    url: string;
    response: APIResponse;
    startedAt: number;
    step?: string;
    requestData?: Record<string, unknown>;
  }): Promise<void> {
    const endpoint = safeEndpoint(options.url);
    if (!endpoint.includes(API_PREFIX)) return;
    const body = await readApiResponse(options.response);
    const expected = this.matchExpectedResponse({
      method: options.method.toUpperCase(),
      endpoint,
      status: options.response.status(),
    });
    this.add({
      requestTimestamp: new Date(options.startedAt).toISOString(),
      method: options.method.toUpperCase(),
      endpoint,
      httpStatus: options.response.status(),
      durationMs: Math.max(0, Date.now() - options.startedAt),
      testStep: options.step || this.currentStep,
      requestSource: 'direct APIRequestContext',
      requestData: options.requestData
        ? sanitizeRequestData(JSON.stringify(options.requestData))
        : 'Not captured',
      responseData: body.data,
      applicationErrorCode: body.errorCode,
      applicationErrorMessage: body.message,
      correlationId: body.correlationId,
      businessStatus: classifyBusinessStatus(options.response.status(), body.success, body.message),
      failureCategory: classifyFailure(options.response.status(), body.success, body.message),
      expectedOutcome: expected?.description,
    });
  }

  async requestDirect(options: {
    method: string;
    url: string;
    step?: string;
    requestData?: Record<string, unknown>;
    send: () => Promise<APIResponse>;
  }): Promise<APIResponse> {
    const startedAt = Date.now();
    try {
      const response = await options.send();
      await this.recordDirectResponse({
        method: options.method,
        url: options.url,
        response,
        startedAt,
        step: options.step,
        requestData: options.requestData,
      });
      return response;
    } catch (error) {
      const endpoint = safeEndpoint(options.url);
      if (endpoint.includes(API_PREFIX)) {
        this.add({
          requestTimestamp: new Date(startedAt).toISOString(),
          method: options.method.toUpperCase(),
          endpoint,
          httpStatus: 'No response',
          durationMs: Math.max(0, Date.now() - startedAt),
          testStep: options.step || this.currentStep,
          requestSource: 'direct APIRequestContext',
          requestData: options.requestData
            ? sanitizeRequestData(JSON.stringify(options.requestData))
            : 'Not captured',
          responseData: 'Not captured',
          businessStatus: 'request failed before response',
          failureCategory: 'network_or_timeout',
          applicationErrorMessage: sanitizeText(
            error instanceof Error ? error.message : 'Direct API request failed without a response.'
          ),
        });
      }
      throw error;
    }
  }

  async flush(): Promise<void> {
    this.stopped = true;
    await Promise.all([...this.pending]);
    await attachJson(this.testInfo, 'benepay-api-diagnostics.json', {
      captureStatus: this.diagnostics.length
        ? 'matching_api_requests_captured'
        : 'completed_no_matching_api_requests',
      diagnostics: this.diagnostics,
    });
  }

  private onRequest(request: Request): void {
    if (this.stopped || !isApplicationApi(request.url())) return;
    const entry: Record<string, unknown> = {
      requestTimestamp: new Date().toISOString(),
      method: request.method(),
      endpoint: safeEndpoint(request.url()),
      testStep: this.currentStep,
      requestSource: 'browser',
      requestData: sanitizeRequestData(request.postData()),
    };
    const cognitoOperation = request.headers()['x-amz-target']?.split('.').pop();
    if (cognitoOperation && isCognitoRequest(request.url())) {
      entry.requestData = {
        ...(typeof entry.requestData === 'object' ? entry.requestData as Record<string, unknown> : {}),
        operation: sanitizeText(cognitoOperation),
      };
    }
    apiRequestEntries.set(request, entry);
  }

  private onResponse(response: Response): void {
    const request = response.request();
    const entry = apiRequestEntries.get(request);
    if (!entry || this.stopped) return;
    const pending = (async () => {
      const body = await readBrowserResponse(response);
      const start = Date.parse(String(entry.requestTimestamp));
      const message = body.message || '';
      Object.assign(entry, {
        httpStatus: response.status(),
        durationMs: Number.isFinite(start) ? Math.max(0, Date.now() - start) : 'Not captured',
        responseData: body.data,
        applicationErrorCode: body.errorCode,
        applicationErrorMessage: message,
        correlationId: body.correlationId,
        businessStatus: classifyBusinessStatus(response.status(), body.success, message),
        failureCategory: classifyFailure(response.status(), body.success, message),
        expectedOutcome: this.matchExpectedResponse({
          method: request.method(),
          endpoint: String(entry.endpoint),
          status: response.status(),
          operation: String((entry.requestData as Record<string, unknown>)?.operation || ''),
        })?.description,
      });
      this.add(entry);
    })().catch(() => {
      this.add({ ...entry, httpStatus: response.status(), responseData: 'Not captured', businessStatus: 'response capture failed' });
    }).finally(() => this.pending.delete(pending));
    this.pending.add(pending);
  }

  private onRequestFailed(request: Request): void {
    const entry = apiRequestEntries.get(request);
    if (!entry || this.stopped) return;
    this.add({
      ...entry,
      durationMs: 'Not captured',
      businessStatus: 'request failed before response',
      failureCategory: 'network_or_timeout',
      applicationErrorMessage: sanitizeText(request.failure()?.errorText || 'Request failed without a response.'),
    });
    apiRequestEntries.delete(request);
  }

  private add(entry: Record<string, unknown>): void {
    if (this.diagnostics.length < MAX_DIAGNOSTICS) this.diagnostics.push(entry);
  }

  private matchExpectedResponse(response: {
    method: string;
    endpoint: string;
    status: number;
    operation?: string;
  }) {
    return this.expectedResponses.find((expectation) =>
      expectation.method === response.method.toUpperCase() &&
      response.endpoint.includes(expectation.endpointIncludes) &&
      expectation.status === response.status &&
      (!expectation.operation || expectation.operation === response.operation)
    );
  }
}

const apiRequestEntries = new WeakMap<Request, Record<string, unknown>>();

async function attachJson(testInfo: TestInfo, name: string, value: unknown): Promise<void> {
  await testInfo.attach(name, {
    body: Buffer.from(JSON.stringify(sanitizeObject(value), null, 2).slice(0, 64_000)),
    contentType: 'application/json',
  });
}

function isApplicationApi(url: string): boolean {
  return safeEndpoint(url).includes(API_PREFIX) || isCognitoRequest(url);
}

function isCognitoRequest(url: string): boolean {
  try {
    return /^cognito-idp\.[a-z0-9-]+\.amazonaws\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

function safeEndpoint(url: string): string {
  try {
    const parsed = new URL(url);
    const endpoint = isCognitoRequest(url)
      ? `/identity-provider${parsed.pathname === '/' ? '/auth' : parsed.pathname}`
      : parsed.pathname;
    return endpoint
      .replace(/\/[0-9]+(?=\/|$)/g, '/:id')
      .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/:id')
      .slice(0, 500);
  } catch {
    return 'Not captured';
  }
}

function sanitizeRequestData(raw: string | null): Record<string, unknown> | string {
  if (!raw) return 'Not captured';
  if (raw.length > MAX_RESPONSE_BYTES) return 'Omitted: payload exceeds size limit';
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 'Omitted: request body is not structured JSON';
  }
  const allowed = new Set(['currency', 'lineItemCount', 'invoiceStatus', 'lookupId', 'fileType']);
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(asRecord(parsed))) {
    if (allowed.has(key) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
      result[key] = typeof value === 'string' ? sanitizeText(value) : value;
    } else if (['amount', 'totalAmount'].includes(key)) {
      result[key] = '[masked]';
    } else if (['clientId', 'supplierId', 'invoiceId', 'invoiceNo', 'invoiceNumber'].includes(key)) {
      result[key] = maskIdentifier(value);
    }
  }
  return result;
}

async function readBrowserResponse(response: Response): Promise<ApiBodySummary> {
  try {
    const contentType = response.headers()['content-type'] || '';
    if (!/application\/(?:x-amz-)?json/i.test(contentType)) return {};
    const body = await response.body();
    if (body.byteLength > MAX_RESPONSE_BYTES) return { message: 'Response omitted: size limit exceeded' };
    const summary = summarizeApiBody(JSON.parse(body.toString('utf8')));
    summary.correlationId ||= correlationHeader(response.headers());
    return summary;
  } catch {
    return { message: 'Response body could not be parsed; body omitted.' };
  }
}

async function readApiResponse(response: APIResponse): Promise<ApiBodySummary> {
  try {
    const contentType = response.headers()['content-type'] || '';
    if (!/application\/(?:x-amz-)?json/i.test(contentType)) return {};
    const body = await response.body();
    if (body.byteLength > MAX_RESPONSE_BYTES) return { message: 'Response omitted: size limit exceeded' };
    const summary = summarizeApiBody(JSON.parse(body.toString('utf8')));
    summary.correlationId ||= correlationHeader(response.headers());
    return summary;
  } catch {
    return { message: 'Response body could not be parsed; body omitted.' };
  }
}

interface ApiBodySummary {
  success?: boolean;
  message?: string;
  errorCode?: string;
  correlationId?: string;
  data?: Record<string, unknown> | string;
}

function summarizeApiBody(value: unknown): ApiBodySummary {
  const root = asRecord(value);
  const data = asRecord(root.data);
  const details = Object.keys(data).length ? data : root;
  const validationErrors = Array.isArray(root.validationErrors)
    ? root.validationErrors.filter((item): item is string => typeof item === 'string').join('; ')
    : '';
  const message = stringValue(root.message) || stringValue(root.errorMessage) ||
    stringValue(details.message) || validationErrors || undefined;
  const errorCode = stringValue(root.errorCode) || stringValue(root.code) ||
    stringValue(root.__type) || stringValue(details.errorCode);
  const correlationId = stringValue(root.correlationId) || stringValue(root.requestId) ||
    stringValue(root.traceId) || stringValue(details.correlationId);
  const safeData: Record<string, unknown> = {};
  for (const key of ['status', 'invoiceStatus', 'success', 'code', 'errorCode', 'validRows']) {
    const item = details[key];
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') safeData[key] = item;
  }
  if (Array.isArray(details.validationErrors)) {
    safeData.validationErrors = details.validationErrors
      .filter((item): item is string => typeof item === 'string')
      .slice(0, 20)
      .map(sanitizeText);
  }
  return {
    success: typeof root.success === 'boolean'
      ? root.success
      : typeof details.success === 'boolean' ? details.success : undefined,
    message: message ? sanitizeText(message) : undefined,
    errorCode: errorCode ? sanitizeText(errorCode) : undefined,
    correlationId: correlationId ? maskIdentifier(correlationId) : undefined,
    data: Object.keys(safeData).length ? safeData : 'Not captured',
  };
}

function classifyBusinessStatus(httpStatus: number, success?: boolean, message?: string): string {
  if (httpStatus >= 400) return 'HTTP failure';
  if (success === false || /not available|invalid|required|duplicate|cannot|blocked/i.test(message || '')) {
    return 'business validation failure';
  }
  return success === true ? 'business success' : 'Not captured';
}

function classifyFailure(httpStatus: number, success?: boolean, message?: string): string {
  if (httpStatus >= 500) return 'server error';
  if (httpStatus >= 400) return 'HTTP error';
  if (success === false || /not available|invalid|required|duplicate|cannot|blocked/i.test(message || '')) {
    return 'business validation';
  }
  return 'none observed';
}

function sanitizeObject(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeText(value);
  if (Array.isArray(value)) return value.slice(0, 500).map(sanitizeObject);
  if (!value || typeof value !== 'object') return value;
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (/password|authorization|cookie|secret|token|mfa|iban|bank|accountnumber/i.test(key)) {
      output[key] = '[redacted]';
    } else if (/amount|unitPrice|taxAmount|invoiceTotal/i.test(key)) {
      output[key] = '[masked]';
    } else if (/clientSupplierReference/i.test(key) && item) {
      output[key] = '[masked]';
    } else if (/clientId|supplierId|invoiceId|invoiceNo|invoiceNumber|invoiceReference|applicationRecordId|batchId|batchNo|batchReference/i.test(key)) {
      output[key] = maskIdentifier(item);
    } else {
      output[key] = sanitizeObject(item);
    }
  }
  return output;
}

function sanitizeText(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\b(password|passwd|authorization|cookie|secret|token|otp|mfa)\s*[:=]\s*[^,\s;]+/gi, '$1=[redacted]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email redacted]')
    .replace(/\b(?:PW-\d+-\d+-[A-Za-z0-9-]+|I\d{3}-\d+-\d+)\b/gi, '[invoice reference redacted]')
    .replace(/\b(?:GBP|USD|EUR)\s*[\d,]+(?:\.\d{1,2})?\b/gi, '[amount redacted]')
    .replace(/\b(?:\d{1,3}[ -]){2,}\d{2,4}\b/g, '[financial identifier redacted]')
    .replace(/\b(?:\d[ -]*?){10,19}\b/g, '[identifier redacted]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 2_000);
}

function maskIdentifier(value: unknown): string {
  const text = String(value ?? '');
  return text.length <= 4 ? '***' : `***${text.slice(-4)}`;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function correlationHeader(headers: Record<string, string>): string | undefined {
  const value = headers['x-correlation-id'] || headers['x-request-id'] || headers['trace-id'];
  return value ? maskIdentifier(value) : undefined;
}
