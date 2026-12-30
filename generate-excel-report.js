import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SHEETS = [
  '01_Execution_Summary',
  '02_QA_Test_Results',
  '03_BA_Business_Validation',
  '04_API_Analysis',
  '05_Defects_Blockers',
  '06_Test_Data',
  '07_Execution_Evidence',
];
const NAVY = '17365D';
const WHITE = 'FFFFFF';

export async function writeExecutionWorkbook(execution, outputDirectory) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'BenePay Playwright Automation';
  workbook.created = new Date();
  workbook.modified = new Date();
  workbook.subject = 'Sanitized Playwright execution report';
  workbook.company = 'BenePay Automation';

  const summary = workbook.addWorksheet(SHEETS[0]);
  writeSummary(summary, execution);
  writeTable(workbook.addWorksheet(SHEETS[1]), [
    'Test Case ID', 'Mantis/Jira ID', 'Module', 'Scenario', 'Preconditions', 'Retry', 'Test Step Number',
    'Test Step Description', 'Expected Result', 'Actual Result', 'Step Status', 'Overall Test Status',
    'Duration (ms)', 'Failed Assertion', 'Error Message', 'Evidence Reference',
  ], qaRows(execution));
  writeTable(workbook.addWorksheet(SHEETS[2]), [
    'Requirement/Ticket Reference', 'Business Scenario', 'Business Rule', 'Acceptance Criteria',
    'Expected Behaviour', 'Actual Behaviour', 'Business Validation Status', 'Business Impact',
    'Dependency', 'Remarks',
  ], businessRows(execution));
  writeTable(workbook.addWorksheet(SHEETS[3]), [
    'Execution ID', 'Test Case ID', 'Retry', 'Test Step', 'Request Timestamp', 'HTTP Method',
    'Sanitized API Endpoint', 'HTTP Status', 'Response Duration (ms)', 'Business-Level Status',
    'Expected Outcome', 'Application Error Code', 'Application Error Message', 'Correlation/Request ID',
    'Sanitized Relevant Request Data', 'Sanitized Relevant Response Data', 'Failure Category',
    'Request Source',
  ], apiRows(execution));
  writeTable(workbook.addWorksheet(SHEETS[4]), [
    'Mantis/Jira ID', 'Module', 'Scenario', 'Environment', 'Failed Step', 'Observed Error',
    'Failure Category', 'Suspected Cause', 'Confirmed Root Cause', 'Business Impact',
    'Suggested Next Action', 'Evidence Reference',
  ], defectRows(execution));
  writeTable(workbook.addWorksheet(SHEETS[5]), [
    'Test Case ID', 'Environment', 'Parameter Group', 'Parameter', 'Value',
  ], testDataRows(execution));
  writeTable(workbook.addWorksheet(SHEETS[6]), [
    'Test Case ID', 'Retry', 'Artifact Type', 'Artifact Filename', 'Relative Path or Approved Reference',
    'HTML Report Reference', 'Screenshot Reference', 'Trace Reference', 'Error Context Reference',
    'Source Specification', 'Failed Source Line',
  ], evidenceRows(execution));

  fs.mkdirSync(outputDirectory, { recursive: true });
  const stamp = timestampForFilename(new Date(execution.generatedAt || Date.now()));
  const environment = safeFilename(execution.environment || 'unknown');
  const baseName = `BenePay_${environment}_Execution_${stamp}`;
  let outputFile = path.join(outputDirectory, `${baseName}.xlsx`);
  let collision = 1;
  while (fs.existsSync(outputFile)) {
    outputFile = path.join(outputDirectory, `${baseName}_${String(collision).padStart(2, '0')}.xlsx`);
    collision += 1;
  }
  await workbook.xlsx.writeFile(outputFile);
  return outputFile;
}

export function getGitMetadata(cwd = process.cwd()) {
  let status;
  try {
    status = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    status = undefined;
  }
  return {
    branch: gitValue(['branch', '--show-current'], cwd),
    commit: gitValue(['rev-parse', '--short', 'HEAD'], cwd),
    hasWorkingTreeChanges: status === undefined ? undefined : status.length > 0,
  };
}

export function defaultOutputDirectory(environment = process.env.ENVIRONMENT || 'unknown') {
  return path.resolve('reports', safeFilename(environment.toLowerCase()), 'excel');
}

function writeSummary(sheet, execution) {
  sheet.columns = [
    { header: 'Metric', key: 'metric', width: 34 },
    { header: 'Value', key: 'value', width: 54 },
  ];
  const finalTests = (execution.tests || []).filter((test) => test.finalAttempt !== false);
  const counts = execution.counts || countOutcomes(finalTests);
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  const measuredOutcomes = counts.passed + counts.failed + counts.timedOut + counts.interrupted;
  const passPercentage = measuredOutcomes ? (counts.passed / measuredOutcomes) : 'Not captured';
  const start = execution.startTime ? new Date(execution.startTime) : undefined;
  const end = execution.endTime ? new Date(execution.endTime) : undefined;
  const rawDuration = execution.duration ?? (start && end ? end.getTime() - start.getTime() : undefined);
  const duration = typeof rawDuration === 'number' && Number.isFinite(rawDuration)
    ? rawDuration
    : 'Not captured';
  const summaryRows = [
    ['Project name', execution.projectName || 'BenePay Automation'],
    ['Execution ID', execution.executionId || 'Not captured'],
    ['Environment', execution.environment || 'Not captured'],
    ['Execution date/time (UTC)', toDate(execution.startTime)],
    ['Execution timezone', execution.timezone || 'Not captured'],
    ['Start time (UTC)', toDate(execution.startTime)],
    ['End time (UTC)', toDate(execution.endTime)],
    ['Duration (ms)', duration],
    ['Browser', execution.browser || 'Not captured'],
    ['Git branch', execution.gitBranch || 'Not captured'],
    ['Git commit', execution.gitCommit || 'Not captured'],
    ['Git working tree', execution.gitWorkingTreeChanges === true ? 'Uncommitted changes present' : execution.gitWorkingTreeChanges === false ? 'Clean' : 'Not captured'],
    ['Total tests', total],
    ['Passed', counts.passed],
    ['Failed', counts.failed],
    ['Skipped', counts.skipped],
    ['Timed out', counts.timedOut],
    ['Interrupted', counts.interrupted],
    ['Other actual outcomes', counts.other],
    ['Pass percentage', passPercentage],
    ['Business-blocker count', execution.businessBlockerCount ?? businessBlockerCount(execution.tests || [])],
    ['HTML report', execution.htmlReportReference || 'Not captured'],
    ['Report generated at (UTC)', toDate(execution.generatedAt) || new Date()],
  ];
  for (const [metric, value] of summaryRows) sheet.addRow({ metric, value: safeCell(value) });
  for (const rowNumber of [5, 7, 8, 24]) {
    sheet.getCell(`B${rowNumber}`).numFmt = 'yyyy-mm-dd hh:mm:ss" UTC"';
  }
  const moduleStart = summaryRows.length + 3;
  sheet.getCell(`A${moduleStart}`).value = 'Module-wise results';
  sheet.getCell(`A${moduleStart}`).font = { bold: true, color: { argb: NAVY } };
  const header = sheet.getRow(moduleStart + 1);
  ['Module', 'Total', 'Passed', 'Failed', 'Skipped', 'Other', 'API Requests', 'Tests captured', 'Capture Coverage'].forEach((value, index) => {
    header.getCell(index + 1).value = value;
  });
  styleHeader(header);
  const modules = new Map();
  for (const test of finalTests) {
    const module = test.module || moduleFromFile(test.file);
    if (!modules.has(module)) modules.set(module, []);
    modules.get(module).push(test);
  }
  for (const [module, tests] of modules) {
    const moduleCounts = countOutcomes(tests);
    sheet.addRow([
      safeCell(module),
      tests.length,
      moduleCounts.passed,
      moduleCounts.failed,
      moduleCounts.skipped,
      moduleCounts.other + moduleCounts.timedOut + moduleCounts.interrupted,
      tests.reduce((sum, test) => sum + (test.apiDiagnostics || []).length, 0),
      tests.filter((test) => test.apiCaptureStatus !== undefined).length,
      tests.some((test) => test.apiCaptureStatus !== undefined)
        ? tests.filter((test) => test.apiCaptureStatus !== undefined).length / tests.length
        : 'Not captured',
    ]);
  }
  sheet.getCell('B21').numFmt = '0.0%';
  for (let rowNumber = moduleStart + 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    sheet.getCell(rowNumber, 9).numFmt = '0.0%';
  }
  sheet.getColumn(2).alignment = { vertical: 'top', wrapText: true };
  sheet.getColumn(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
}

function writeTable(sheet, headers, rows) {
  sheet.addRow(headers.map(safeCell));
  for (const row of rows) sheet.addRow(row.map(safeCell));
  styleHeader(sheet.getRow(1));
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  if (rows.length) sheet.autoFilter = { from: 'A1', to: `${columnName(headers.length)}1` };
  for (let column = 1; column <= headers.length; column += 1) {
    const header = String(headers[column - 1]);
    let width = Math.min(42, Math.max(14, header.length + 3));
    if (/error|message|actual|expected|business rule|acceptance|impact|remarks|request data|response data|parameters|dependency|cause|next action|precondition/i.test(header)) {
      width = 38;
    }
    if (/endpoint|reference|path|evidence|specification/i.test(header)) width = 44;
    sheet.getColumn(column).width = width;
    sheet.getColumn(column).alignment = { vertical: 'top', wrapText: true };
  }
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    for (let column = 1; column <= headers.length; column += 1) {
      const cell = row.getCell(column);
      const header = String(headers[cell.col - 1]);
      if (cell.value instanceof Date) {
        cell.numFmt = /timestamp/i.test(header) ? 'yyyy-mm-dd hh:mm:ss" UTC"' : 'yyyy-mm-dd';
      } else if (typeof cell.value === 'number' && /duration|amount|line-item count/i.test(header)) {
        cell.numFmt = /duration|line-item count/i.test(header) ? '#,##0' : '#,##0.00';
      }
    }
    const statusColumn = headers.findIndex((header) => /status/i.test(header)) + 1;
    if (statusColumn > 0) colorStatus(row.getCell(statusColumn));
  }
}

function qaRows(execution) {
  const rows = [];
  for (const test of execution.tests || []) {
    const steps = flattenSteps(test.steps || []);
    const failedError = test.errors?.[0] || {};
    const failedAssertion = assertionMessage(failedError.message);
    if (!steps.length) {
      rows.push([
        test.testCaseId || 'Not captured', test.ticketId || 'Not provided', test.module || moduleFromFile(test.file),
        test.scenario || test.title || 'Not captured', test.preconditions || 'Not captured',
        test.retry ?? 0, 'N/A', 'No test.step details captured',
        test.expectedResult || 'Not provided',
        test.actualResult || (failedError.message ? 'Test failed; see error message.' : 'No step-level actual result captured.'),
        'Not captured', test.status || 'unknown', test.duration || 0,
        failedAssertion || (test.status === 'passed' ? 'N/A' : 'Not captured'),
        failedError.message || (test.status === 'passed' ? 'N/A' : 'Not captured'), evidenceFor(test),
      ]);
      continue;
    }
    for (const step of steps) {
      rows.push([
        test.testCaseId || 'Not captured', test.ticketId || 'Not provided', test.module || moduleFromFile(test.file),
        test.scenario || test.title || 'Not captured', test.preconditions || 'Not captured',
        test.retry ?? 0, step.number, step.description, step.expected || 'Not provided', step.actual || 'Not captured',
        step.status, test.status || 'unknown', step.duration,
        assertionMessage(step.error?.message) || (test.status === 'passed' ? 'N/A' : 'Not captured'),
        step.error?.message || (test.status === 'passed' ? 'N/A' : 'Not captured'), evidenceFor(test),
      ]);
    }
  }
  return rows;
}

function businessRows(execution) {
  const rows = [];
  for (const test of (execution.tests || []).filter((item) => item.finalAttempt !== false)) {
    const validations = test.businessValidations || [];
    const apiBlockers = (test.apiDiagnostics || []).filter((entry) =>
      !entry.expectedOutcome && /business validation failure/i.test(entry.businessStatus || '')
    );
    const entries = validations.length
      ? validations
      : apiBlockers.map((entry) => ({
          scenario: test.scenario || test.title,
          actualBehaviour: entry.applicationErrorMessage || 'Business validation failure; details not captured.',
          status: 'blocked',
          dependency: 'Not established',
          remarks: `HTTP ${entry.httpStatus ?? 'status not captured'} from ${entry.endpoint || 'application API'}.`,
        }));
    for (const validation of entries) {
      rows.push([
        validation.reference || test.ticketId || 'Not provided',
        validation.scenario || test.scenario || test.title || 'Not captured',
        validation.businessRule || 'Not captured',
        validation.acceptanceCriteria || 'Not captured',
        validation.expectedBehaviour || 'Not captured',
        validation.actualBehaviour || 'Not captured',
        validation.expected === true
          ? `Expected outcome - ${validation.status || 'validation'}`
          : validation.status || 'Not captured',
        validation.businessImpact || 'Not captured',
        validation.dependency || 'Not captured',
        validation.remarks || 'Not captured',
      ]);
    }
  }
  return rows.length ? rows : [[
    'Not provided', 'No structured business validation recorded', 'N/A', 'N/A', 'N/A',
    'N/A', 'Not captured', 'N/A', 'N/A',
    'Business validation metadata was not captured for this execution.',
  ]];
}

function apiRows(execution) {
  const rows = [];
  for (const test of execution.tests || []) {
    for (const diagnostic of test.apiDiagnostics || []) {
      rows.push([
        execution.executionId || 'Not captured', test.testCaseId || 'Not captured', test.retry ?? 0,
        diagnostic.testStep || 'Not captured', toDate(diagnostic.requestTimestamp),
        diagnostic.method || 'Not captured', diagnostic.endpoint || 'Not captured',
        diagnostic.httpStatus ?? 'Not captured', diagnostic.durationMs ?? 'Not captured',
        diagnostic.businessStatus || 'Not captured', diagnostic.expectedOutcome || 'Not provided',
        diagnostic.applicationErrorCode || 'Not captured',
        diagnostic.applicationErrorMessage || 'Not captured', diagnostic.correlationId || 'Not captured',
        JSON.stringify(diagnostic.requestData || 'Not captured'),
        JSON.stringify(diagnostic.responseData || 'Not captured'),
        diagnostic.failureCategory || 'Not captured', diagnostic.requestSource || 'Not captured',
      ]);
    }
    if (!(test.apiDiagnostics || []).length && test.apiCaptureStatus) {
      const noRequests = test.apiCaptureStatus === 'completed_no_matching_api_requests';
      rows.push([
        execution.executionId || 'Not captured', test.testCaseId || 'Not captured', test.retry ?? 0,
        'Not captured', 'Not captured', 'Not captured', 'Not captured',
        'Not captured', 'Not captured', 'Not captured', 'Not provided', 'Not captured',
        noRequests ? 'No matching API requests' : 'Not captured',
        'Not captured', 'Not captured', 'Not captured', 'Not captured',
        noRequests ? 'No matching API requests' : 'Not captured',
      ]);
    }
  }
  return rows.length ? rows : [[
    execution.executionId || 'Not captured', 'Not captured', 'Not captured', 'Not captured', 'Not captured',
    'Not captured', 'Not captured', 'Not captured', 'Not captured', 'Not captured',
    'Not captured', 'Not provided', 'Not captured', 'Not captured', 'Not captured',
    'Not captured', 'Not captured', 'Not captured',
  ]];
}

function defectRows(execution) {
  const rows = [];
  for (const test of (execution.tests || []).filter((item) => item.finalAttempt !== false)) {
    const blockers = test.defects || [];
    const apiBlockers = (test.apiDiagnostics || []).filter((entry) =>
      !entry.expectedOutcome && /business validation failure/i.test(entry.businessStatus || '')
    );
    if (blockers.length) {
      for (const blocker of blockers) {
        rows.push([
          blocker.ticketId || test.ticketId || 'Not provided', test.module || moduleFromFile(test.file),
          blocker.scenario || test.scenario || test.title || 'Not captured',
          execution.environment || 'Not captured', blocker.failedStep || 'Not captured',
          blocker.observedError || test.errors?.[0]?.message || 'Not captured',
          blocker.failureCategory || 'unknown', blocker.suspectedCause || 'Not captured',
          blocker.confirmedRootCause || 'Not established', blocker.businessImpact || 'Not captured',
          blocker.suggestedNextAction || 'Not captured', evidenceFor(test),
        ]);
      }
    } else if (apiBlockers.length) {
      for (const blocker of apiBlockers) {
        rows.push([
          test.ticketId || 'Not provided', test.module || moduleFromFile(test.file),
          test.scenario || test.title || 'Not captured', execution.environment || 'Not captured',
          blocker.testStep || 'Not captured',
          blocker.applicationErrorMessage || 'Business validation failure; details not captured.',
          'unknown', 'Not established', 'Not established',
          'Workflow blocked at the recorded business validation.',
          'Investigate the captured business validation with the application owner.',
          evidenceFor(test),
        ]);
      }
    } else if (test.status && !['passed', 'skipped'].includes(test.status)) {
      rows.push([
        test.ticketId || 'Not provided', test.module || moduleFromFile(test.file),
        test.scenario || test.title || 'Not captured', execution.environment || 'Not captured',
        test.failedStep || 'Not captured', test.errors?.[0]?.message || 'Not captured',
        test.failureCategory || 'unknown', test.suspectedCause || 'Not captured',
        test.confirmedRootCause || 'Not established', test.businessImpact || 'Not captured',
        test.suggestedNextAction || 'Investigate the recorded failure; do not assume an application defect.',
        evidenceFor(test),
      ]);
    }
  }
  return rows.length ? rows : [[
    'Not provided', 'N/A', 'N/A', execution.environment || 'Not captured',
    'N/A', 'N/A', 'N/A', 'N/A', 'Not established',
    'N/A', 'No unexpected failures or business blockers recorded.', 'N/A',
  ]];
}

function testDataRows(execution) {
  const rows = [];
  const approvedParameterNames = new Set([
    'recordCount', 'lineItemCount', 'currency', 'fileType', 'invoiceDate', 'dueDate',
    'approvalConfiguration', 'finalBusinessStatus', 'executionScope', 'paymentRelease',
    'batchReference',
  ]);
  for (const test of (execution.tests || []).filter((item) => item.finalAttempt !== false)) {
    const data = test.testData || {};
    const common = [test.testCaseId || 'Not captured', execution.environment || 'Not captured'];
    const parameters = [
      ['Client/supplier', 'clientSupplierReference'],
      ['Invoice', 'invoiceReference'],
      ['Application record', 'applicationRecordId'],
      ['Invoice', 'currency'],
      ['Invoice', 'amount'],
      ['Invoice', 'lineItemCount'],
      ['Invoice', 'invoiceDate'],
      ['Invoice', 'dueDate'],
      ['Approval', 'approvalConfiguration'],
      ['Scenario', 'finalBusinessStatus'],
    ];
    for (const [group, key] of parameters) {
      if (data[key] === undefined) continue;
      const value = key === 'invoiceDate' || key === 'dueDate' ? parseDmy(data[key]) : data[key];
      rows.push([...common, group, key, formatParameterValue(value)]);
    }
    for (const [key, value] of Object.entries(data.additionalParameters || {})) {
      rows.push([
        ...common,
        'Scenario',
        key,
        approvedParameterNames.has(key) ? formatParameterValue(value) : 'Redacted: parameter not allowlisted',
      ]);
    }
  }
  return rows;
}

function evidenceRows(execution) {
  const rows = [];
  const seen = new Set();
  const add = (row) => {
    const key = JSON.stringify(row);
    if (!seen.has(key)) {
      seen.add(key);
      rows.push(row);
    }
  };
  for (const test of execution.tests || []) {
    if (test.file) {
      add([
        test.testCaseId || 'Not captured', 'N/A', 'Source specification', path.basename(test.file),
        test.file, 'Not captured', 'N/A', 'N/A', 'N/A', test.file, test.failedLine ?? 'N/A',
      ]);
    }
    const attachments = test.attachments || [];
    for (const attachment of attachments) {
      if (attachment.exists === false) continue;
      if (!attachment.path) continue;
      const type = attachment.type || inferArtifactType(attachment.name);
      add([
        test.testCaseId || 'Not captured', test.retry ?? 0, type, attachment.name || 'Not captured',
        attachment.path, 'Not captured',
        type === 'screenshot' ? attachment.path : 'Not captured',
        type === 'trace' ? attachment.path : 'Not captured',
        type === 'error-context' ? attachment.path : 'Not captured',
        test.file || 'Not captured', test.failedLine ?? 'Not captured',
      ]);
    }
  }
  if (execution.htmlReportReference && execution.htmlReportReference !== 'Not captured') {
    add([
      'N/A', 'N/A', 'HTML report', 'Playwright HTML report', execution.htmlReportReference,
      execution.htmlReportReference, 'N/A', 'N/A', 'N/A', 'N/A', 'N/A',
    ]);
  }
  return rows.length ? rows : [[...Array(11).fill('Not captured')]];
}

function flattenSteps(steps, output = []) {
  for (const step of steps) {
    if (step.category === 'test.step' || step.type === 'test.step') {
      output.push({
        number: output.length + 1,
        description: step.title || 'Not captured',
        expected: step.expected || 'Not captured',
        actual: step.actual || (step.error ? 'Step failed.' : 'Not captured'),
        status: step.status || (step.error ? 'failed' : 'Not captured'),
        duration: step.duration || 0,
        error: step.error,
      });
    }
    flattenSteps(step.steps || [], output);
  }
  return output;
}

function countOutcomes(tests) {
  const result = { passed: 0, failed: 0, skipped: 0, timedOut: 0, interrupted: 0, other: 0 };
  for (const test of tests) {
    if (test.status === 'passed') result.passed += 1;
    else if (test.status === 'failed') result.failed += 1;
    else if (test.status === 'skipped') result.skipped += 1;
    else if (test.status === 'timedOut') result.timedOut += 1;
    else if (test.status === 'interrupted') result.interrupted += 1;
    else result.other += 1;
  }
  return result;
}

function businessBlockerCount(tests) {
  return tests.filter((test) => test.finalAttempt !== false).reduce((sum, test) => {
    const explicit = (test.businessValidations || []).filter((entry) =>
      entry.expected !== true &&
      /blocked|failed|business.validation.failure/i.test(entry.status || '')
    );
    if (explicit.length) return sum + explicit.length;
    return sum + (test.apiDiagnostics || []).filter((entry) =>
      !entry.expectedOutcome && /business validation failure/i.test(entry.businessStatus || '')
    ).length;
  }, 0);
}

function evidenceFor(test) {
  const paths = (test.attachments || []).filter((item) => item.exists !== false).map((item) => item.path || item.name);
  return paths.length ? paths.join('\n') : 'Not captured';
}

function styleHeader(row) {
  row.height = 32;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: WHITE } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    cell.alignment = { vertical: 'middle', wrapText: true };
    cell.border = { bottom: { style: 'thin', color: { argb: '9FBAD0' } } };
  });
}

function colorStatus(cell) {
  const value = String(cell.value || '').toLowerCase();
  let color = '';
  if (/^(passed|pass|success|business success|clear)$/.test(value)) color = 'E2F0D9';
  else if (/block|business validation failure|not established/.test(value)) color = 'FFF2CC';
  else if (/^(failed|fail|error|http failure|http error)$/.test(value)) color = 'FCE4D6';
  else if (/skip|not captured|not executed|not provided|not applicable|\bn\/a\b/.test(value)) color = 'E7E6E6';
  if (color) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
}

function safeCell(value) {
  if (value === null || value === undefined) return 'Not captured';
  if (value instanceof Date) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  let text = String(value).replace(/\u0000/g, '').slice(0, 32_000);
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]');
  text = text.replace(/(authorization|cookie|set-cookie|password|mfa|secret|token)\s*[:=]\s*[^,\s;]+/gi, '$1=[redacted]');
  text = text.replace(/\b(IBAN|BIC|bank account|account number|sort code)\b\s*[:#]?\s*[A-Z0-9 -]{3,}/gi, '$1 [redacted]');
  text = text.replace(/\b(?:\d[ -]*?){10,19}\b/g, '[identifier redacted]');
  text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email redacted]');
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return text;
}

function moduleFromFile(file) {
  if (!file) return 'Not captured';
  const parts = file.replace(/\\/g, '/').split('/');
  const testsIndex = parts.lastIndexOf('tests');
  return testsIndex >= 0 ? parts.slice(testsIndex + 1, -1).join(' / ') || 'General' : 'Not captured';
}

function inferArtifactType(name = '') {
  const value = name.toLowerCase();
  if (/trace/.test(value)) return 'trace';
  if (/screenshot|\.png$|\.jpg$/.test(value)) return 'screenshot';
  if (/error-context/.test(value)) return 'error-context';
  return 'attachment';
}

function timestampForFilename(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}_${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function safeFilename(value) {
  return String(value).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'unknown';
}

function columnName(number) {
  let value = number;
  let name = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function gitValue(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || 'Not captured';
  } catch {
    return 'Not captured';
  }
}

function safeJsonRead(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

async function main() {
  const defaultJson = fs.existsSync(path.resolve('all-results.json'))
    ? path.resolve('all-results.json')
    : path.resolve('test-results', 'results.json');
  const source = process.argv[2] || defaultJson;
  if (!fs.existsSync(source)) {
    console.error(`Playwright JSON report not found: ${source}`);
    process.exitCode = 1;
    return;
  }
  const parsed = safeJsonRead(source);
  const report = Array.isArray(parsed) ? parsed[parsed.length - 1] : parsed;
  const suites = [];
  if (report.suites) suites.push(...report.suites);
  const tests = [];
  const visit = (items) => {
    for (const suite of items || []) {
      for (const spec of suite.specs || []) {
        for (const test of spec.tests || []) {
          const result = test.results?.[test.results.length - 1] || {};
          tests.push({
            title: spec.title,
            file: spec.file || suite.file,
            status: result.status || test.status || 'unknown',
            duration: result.duration || 0,
            errors: result.errors || [],
            steps: result.steps || [],
            attachments: result.attachments || [],
          });
        }
      }
      visit(suite.suites);
    }
  };
  visit(suites);
  const now = new Date();
  const git = getGitMetadata();
  const execution = {
    executionId: `retrospective-${timestampForFilename(now)}`,
    projectName: 'BenePay Automation',
    environment: process.env.ENVIRONMENT || 'unknown',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Not captured',
    startTime: report.stats?.startTime || 'Not captured',
    endTime: now.toISOString(),
    duration: report.stats?.duration || 0,
    gitBranch: git.branch,
    gitCommit: git.commit,
    htmlReportReference: 'Not captured',
    tests,
    generatedAt: now.toISOString(),
  };
  const output = await writeExecutionWorkbook(execution, defaultOutputDirectory(execution.environment));
  console.log(`Excel report generated: ${output}`);
}

function toDate(value) {
  if (!value || value === 'Not captured') return 'Not captured';
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? 'Not captured' : parsed;
}

function parseDmy(value) {
  if (!value || value === 'Not captured') return 'Not captured';
  const match = String(value).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return safeCell(value);
  return new Date(Number(match[3]), Number(match[2]) - 1, Number(match[1]));
}

function assertionMessage(message) {
  if (!message) return '';
  return /expect|assert(?:ion)?|to(?:not)?\s+(?:equal|be|contain|match|have|include)/i.test(message)
    ? message
    : '';
}

function formatParameterValue(value) {
  if (value === undefined || value === null) return 'Not captured';
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('Excel report generation failed:', error instanceof Error ? error.message : 'Unknown error');
    process.exitCode = 1;
  });
}
