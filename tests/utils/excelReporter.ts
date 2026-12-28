import type {
  FullConfig,
  FullResult,
  Reporter,
  TestCase,
  TestResult,
} from '@playwright/test/reporter';
import fs from 'node:fs';
import path from 'node:path';
import {
  defaultOutputDirectory,
  getGitMetadata,
  writeExecutionWorkbook,
} from '../../generate-excel-report.js';

interface AttachmentReference {
  name: string;
  type: string;
  path?: string;
  exists?: boolean;
  [key: string]: unknown;
}

interface ReportTest {
  id: string;
  retry: number;
  finalAttempt: boolean;
  title: string;
  file: string;
  status: string;
  duration: number;
  steps: Record<string, unknown>[];
  errors: Record<string, unknown>[];
  attachments: AttachmentReference[];
  [key: string]: unknown;
}

const STRUCTURED_ATTACHMENTS = new Map([
  ['benepay-test-metadata.json', 'metadata'],
  ['benepay-business-validations.json', 'businessValidations'],
  ['benepay-test-data.json', 'testData'],
  ['benepay-api-diagnostics.json', 'apiDiagnostics'],
]);

export default class ExcelReporter implements Reporter {
  private readonly tests = new Map<string, ReportTest>();
  private startTime = new Date();
  private projectName = 'BenePay Automation';
  private browser = 'Not captured';

  constructor(private readonly options: { outputDir?: string } = {}) {}

  onBegin(config: FullConfig): void {
    this.startTime = new Date();
    const project = config.projects[0];
    this.browser = String(project?.use.channel || project?.use.browserName || 'Not captured');
  }

  async onTestEnd(test: TestCase, result: TestResult): Promise<void> {
    const annotations = Object.fromEntries(
      test.annotations.map((annotation) => [annotation.type, annotation.description || ''])
    );
    const error = result.errors?.find((item) => item.location) || result.errors?.[0] || result.error;
    const file = test.location?.file || '';
    const item: ReportTest = {
      id: test.id,
      retry: result.retry,
      finalAttempt: true,
      title: test.title,
      file: relativePath(file),
      status: result.status,
      duration: result.duration,
      steps: result.steps.map((step) => mapStep(step)),
      errors: error ? [{
        message: formatFailureReason(error.message) || 'Not captured',
        location: error.location ? {
          file: relativePath(error.location.file),
          line: error.location.line,
          column: error.location.column,
        } : undefined,
      }] : [],
      attachments: [],
      testCaseId: annotations.testCaseId || 'Not captured',
      ticketId: annotations.ticketId || 'Not provided',
      module: annotations.module || moduleFromPath(file),
      scenario: annotations.scenario || test.title,
      preconditions: annotations.preconditions || 'Not captured',
      expectedResult: annotations.expectedResult || 'Not captured',
      failedLine: error?.location?.line,
    };

    for (const attachment of result.attachments) {
      const attachmentPath = attachment.path ? relativePath(attachment.path) : undefined;
      const exists = Boolean(attachment.path && fs.existsSync(attachment.path));
      item.attachments.push({
        name: attachment.name,
        type: artifactType(attachment.name, attachment.contentType),
        path: exists ? attachmentPath : undefined,
        exists: attachment.path ? exists : true,
      });

      const key = STRUCTURED_ATTACHMENTS.get(attachment.name);
      if (!key) continue;
      const data = await readStructuredAttachment(attachment);
      if (data !== undefined) {
        if (key === 'apiDiagnostics' && !Array.isArray(data)) {
          const apiData = asRecord(data);
          item.apiDiagnostics = Array.isArray(apiData.diagnostics) ? apiData.diagnostics : [];
          item.apiCaptureStatus = apiData.captureStatus || 'capture completed; status not specified';
        } else {
          item[key] = data;
        }
      }
    }

    const metadata = asRecord(item.metadata);
    for (const key of ['testCaseId', 'ticketId', 'module', 'scenario', 'preconditions', 'expectedResult']) {
      if (metadata[key] !== undefined) item[key] = metadata[key];
    }
    if (Array.isArray(item.businessValidations)) {
      item.defects = item.businessValidations
        .filter((entry) => {
          const validation = asRecord(entry);
          return validation.expected !== true &&
            /blocked|failed|business.validation.failure/i.test(String(validation.status || ''));
        })
        .map((entry) => {
          const validation = asRecord(entry);
          return {
            ticketId: validation.reference || item.ticketId,
            scenario: validation.scenario || item.scenario,
            failedStep: 'Invoice submission',
            observedError: validation.actualBehaviour || 'Not captured',
            failureCategory: validation.failureCategory || 'unknown',
            suspectedCause: validation.dependency || 'Not captured',
            confirmedRootCause: 'Not established',
            businessImpact: validation.businessImpact || 'Not captured',
            suggestedNextAction: validation.remarks || 'Review the validation with the application owner.',
          };
        });
    }
    for (const previous of this.tests.values()) {
      if (previous.id === test.id) previous.finalAttempt = false;
    }
    this.tests.set(`${test.id}:${result.retry}`, item);
  }

  async onEnd(_result: FullResult): Promise<void> {
    const endTime = new Date();
    const environment = process.env.ENVIRONMENT || 'unknown';
    const htmlDirectory = path.resolve(process.env.PLAYWRIGHT_HTML_OUTPUT_DIR || 'playwright-report');
    const htmlIndex = path.join(htmlDirectory, 'index.html');
    const htmlReportReference = fs.existsSync(htmlIndex) ? relativePath(htmlDirectory) : 'Not captured';
    const git = getGitMetadata();
    const tests = [...this.tests.values()];
    const now = new Date();
    const executionId = `pw-${now.toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${process.pid}`;
    const execution = {
      executionId,
      projectName: this.projectName,
      environment,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Not captured',
      startTime: this.startTime.toISOString(),
      endTime: endTime.toISOString(),
      duration: Math.max(0, endTime.getTime() - this.startTime.getTime()),
      browser: this.browser,
      gitBranch: git.branch,
      gitCommit: git.commit,
      gitWorkingTreeChanges: git.hasWorkingTreeChanges,
      htmlReportReference,
      tests,
      generatedAt: now.toISOString(),
    };
    const output = await writeExecutionWorkbook(
      execution,
      this.options.outputDir || process.env.PLAYWRIGHT_EXCEL_OUTPUT_DIR
        ? path.resolve(this.options.outputDir || process.env.PLAYWRIGHT_EXCEL_OUTPUT_DIR || '')
        : defaultOutputDirectory(environment)
    );
    console.log(`Excel execution workbook generated: ${output}`);
  }
}

export function formatFailureReason(message: string | undefined): string {
  if (!message?.trim()) return '';
  const lines = message.replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/);
  const details: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^at\s/.test(trimmed) || /^>?\s*\d+\s*\|/.test(trimmed)) break;
    if (trimmed) details.push(trimmed);
    if (details.length >= 12) break;
  }
  return details.join('\n').slice(0, 8_000);
}

async function readStructuredAttachment(
  attachment: TestResult['attachments'][number]
): Promise<unknown> {
  let content: Buffer | undefined = attachment.body;
  if (!content && attachment.path && fs.existsSync(attachment.path)) {
    const stat = fs.statSync(attachment.path);
    if (stat.size > 64_000) return undefined;
    content = fs.readFileSync(attachment.path);
  }
  if (!content || content.byteLength > 64_000) return undefined;
  try {
    return JSON.parse(content.toString('utf8'));
  } catch {
    return undefined;
  }
}

function mapStep(step: TestResult['steps'][number]): Record<string, unknown> {
  return {
    title: step.title,
    category: step.category,
    duration: step.duration,
    status: step.error ? 'failed' : 'passed',
    actual: step.error
      ? formatFailureReason(step.error.message) || 'Step failed.'
      : step.category === 'test.step' ? 'Step completed without a thrown assertion or error.' : 'Not captured',
    error: step.error ? {
      message: step.error.message || 'Not captured',
      location: step.error.location ? {
        file: relativePath(step.error.location.file),
        line: step.error.location.line,
        column: step.error.location.column,
      } : undefined,
    } : undefined,
    steps: step.steps.map(mapStep),
  };
}

function relativePath(value: string): string {
  const resolved = path.resolve(value);
  const relative = path.relative(process.cwd(), resolved);
  return relative.startsWith('..') ? path.basename(value) : relative;
}

function moduleFromPath(file: string): string {
  const normalized = file.replace(/\\/g, '/');
  const match = normalized.match(/(?:^|\/)tests\/(.+?)\/[^/]+$/);
  return match?.[1]?.replace(/\//g, ' / ') || 'Not captured';
}

function artifactType(name: string, contentType: string): string {
  const value = `${name} ${contentType}`.toLowerCase();
  if (/trace/.test(value)) return 'trace';
  if (/screenshot|image\/png|image\/jpeg/.test(value)) return 'screenshot';
  if (/error-context/.test(value)) return 'error-context';
  return 'attachment';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}
