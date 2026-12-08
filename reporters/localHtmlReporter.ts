import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type {
  FullConfig,
  FullResult,
  Reporter,
  TestCase,
  TestError,
  TestResult,
  TestStep,
  Suite,
} from '@playwright/test/reporter';

interface AttachmentSource {
  name: string;
  contentType: string;
  path?: string;
  body?: Buffer;
}

interface ReportAttachment {
  name: string;
  contentType: string;
  dataUrl?: string;
  preview?: string;
  error?: string;
}

interface ReportStep {
  title: string;
  category: string;
  duration: number;
  error?: string;
  attachments: ReportAttachment[];
  steps: ReportStep[];
}

interface ReportAttempt {
  status: string;
  retry: number;
  duration: number;
  startTime: string;
  workerIndex: number;
  errors: string[];
  stdout: string;
  stderr: string;
  attachments: ReportAttachment[];
  steps: ReportStep[];
}

interface PendingStep extends Omit<ReportStep, 'attachments' | 'steps'> {
  attachments: AttachmentSource[];
  steps: PendingStep[];
}

interface PendingAttempt extends Omit<ReportAttempt, 'attachments' | 'steps'> {
  attachments: AttachmentSource[];
  steps: PendingStep[];
}

interface ReportTest {
  id: string;
  title: string;
  titlePath: string[];
  file: string;
  line: number;
  column: number;
  project: string;
  expectedStatus: string;
  timeout: number;
  tags: string[];
  annotations: Array<{ type: string; description?: string }>;
  outcome: string;
  attempts: ReportAttempt[];
}

interface ClaimLetterCaseData {
  id: string;
  templateId: string;
  templateName: string;
  ruleId: string;
  ruleName: string;
  fields: Array<{ id: string; name: string }>;
  product: string;
  testData: string;
  expectedResult: string;
  negative: boolean;
}

interface FunctionalDifferenceData {
  testCaseId: string;
  ruleId: string;
  ruleName: string;
  expectedResult: string;
  expectedRuleResult?: 'TRUE' | 'FALSE';
  actualRuleResult?: 'TRUE' | 'FALSE';
  expectedOutputText?: string;
  expectedOutputPdfMatches: Record<string, boolean>;
  fields: Array<{
    id: string;
    name: string;
    expectedXmlValue: string;
    actualXmlValue: string;
    expectedPrintedText: string;
    pdfMatches: Record<string, boolean>;
  }>;
}

interface TestRecord {
  test: TestCase;
  attempts: PendingAttempt[];
}

function errorText(error: TestError | undefined): string | undefined {
  if (!error) return undefined;
  return error.stack ?? error.message ?? error.value ?? 'Unknown test error';
}

function outputText(chunks: Array<string | Buffer>): string {
  return chunks.map((chunk) => chunk.toString()).join('');
}

function sourceAttachment(attachment: {
  name: string;
  contentType: string;
  path?: string;
  body?: Buffer;
}): AttachmentSource {
  return {
    name: attachment.name,
    contentType: attachment.contentType,
    path: attachment.path,
    body: attachment.body,
  };
}

function reportStep(step: TestStep): PendingStep {
  return {
    title: step.title,
    category: step.category,
    duration: step.duration,
    error: errorText(step.error),
    attachments: step.attachments.map(sourceAttachment),
    steps: step.steps.map(reportStep),
  };
}

async function hydrateAttachment(
  attachment: AttachmentSource,
): Promise<ReportAttachment> {
  try {
    const body = attachment.body ??
      (attachment.path ? await readFile(attachment.path) : undefined);
    if (!body) {
      return {
        name: attachment.name,
        contentType: attachment.contentType,
        error: 'Attachment has no body or readable file path.',
      };
    }

    const dataUrl = `data:${attachment.contentType};base64,${body.toString('base64')}`;
    const isText =
      attachment.contentType.startsWith('text/') ||
      attachment.contentType === 'application/json';
    return {
      name: attachment.name,
      contentType: attachment.contentType,
      dataUrl,
      preview: isText ? body.toString('utf8') : undefined,
    };
  } catch (error) {
    return {
      name: attachment.name,
      contentType: attachment.contentType,
      error: `Could not read attachment: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${milliseconds} ms`;
  return `${(milliseconds / 1000).toFixed(2)} s`;
}

function renderAttachments(attachments: ReportAttachment[]): string {
  return attachments
    .map((attachment) => {
      const name = escapeHtml(attachment.name);
      if (attachment.error) {
        return `<p class="attachment-error">${name}: ${escapeHtml(attachment.error)}</p>`;
      }

      const uri = attachment.dataUrl ?? '';
      if (attachment.contentType.startsWith('image/')) {
        return `<figure class="image-attachment"><a href="${uri}" target="_blank" rel="noreferrer"><img src="${uri}" alt="${name}" loading="lazy"></a><figcaption>${name}</figcaption></figure>`;
      }
      if (attachment.preview !== undefined) {
        return `<details class="text-attachment"><summary>${name}</summary><pre>${escapeHtml(attachment.preview)}</pre></details>`;
      }
      return `<a class="file-attachment" href="${uri}" download="${name}">${name} <span>Download</span></a>`;
    })
    .join('');
}

function renderSteps(steps: ReportStep[]): string {
  if (steps.length === 0) return '';
  return `<ol class="steps">${steps
    .map((step) => {
      const failed = Boolean(step.error);
      const children = renderSteps(step.steps);
      return `<li class="step ${failed ? 'step-failed' : ''}"><div class="step-heading"><span>${escapeHtml(step.title)}</span><span class="step-meta">${escapeHtml(step.category)} · ${formatDuration(step.duration)}</span></div>${step.error ? `<pre class="error">${escapeHtml(step.error)}</pre>` : ''}${renderAttachments(step.attachments)}${children}</li>`;
    })
    .join('')}</ol>`;
}

function stepTitles(steps: ReportStep[]): string[] {
  return steps.flatMap((step) => [step.title, ...stepTitles(step.steps)]);
}

function removeDuplicateStepAttachments(
  steps: ReportStep[],
  testAttachments: ReportAttachment[],
): ReportStep[] {
  const testAttachmentKeys = new Set(
    testAttachments.map((attachment) => `${attachment.name}:${attachment.dataUrl ?? attachment.error}`),
  );
  return steps.map((step) => ({
    ...step,
    attachments: step.attachments.filter(
      (attachment) =>
        !testAttachmentKeys.has(`${attachment.name}:${attachment.dataUrl ?? attachment.error}`),
    ),
    steps: removeDuplicateStepAttachments(step.steps, testAttachments),
  }));
}

function outcomeClass(test: ReportTest): string {
  if (test.outcome === 'flaky') return 'flaky';
  if (test.outcome === 'skipped') return 'skipped';
  if (test.outcome === 'unexpected') return 'failed';
  const lastAttempt = test.attempts[test.attempts.length - 1];
  return lastAttempt && lastAttempt.status !== 'passed' ? 'expected-failure' : 'passed';
}

function renderAttempt(attempt: ReportAttempt): string {
  const details = [
    attempt.errors.length
      ? `<section><h4>Errors</h4>${attempt.errors.map((error) => `<pre class="error">${escapeHtml(error)}</pre>`).join('')}</section>`
      : '',
    attempt.stdout
      ? `<section><h4>Standard output</h4><pre>${escapeHtml(attempt.stdout)}</pre></section>`
      : '',
    attempt.stderr
      ? `<section><h4>Standard error</h4><pre class="error">${escapeHtml(attempt.stderr)}</pre></section>`
      : '',
    attempt.attachments.length
      ? `<section><h4>Attachments</h4><div class="attachments">${renderAttachments(attempt.attachments)}</div></section>`
      : '',
    attempt.steps.length
      ? `<section><h4>Steps</h4>${renderSteps(attempt.steps)}</section>`
      : '',
  ].join('');
  const attemptName = attempt.retry === 0 ? 'Initial attempt' : `Retry ${attempt.retry}`;

  return `<details class="attempt"><summary>${attemptName} · ${escapeHtml(attempt.status)} · ${formatDuration(attempt.duration)}</summary><div class="attempt-content"><div class="metadata"><span>Started ${escapeHtml(attempt.startTime)}</span><span>Worker ${attempt.workerIndex}</span></div>${details || '<p>No additional details were recorded.</p>'}</div></details>`;
}

function renderTest(test: ReportTest): string {
  const status = outcomeClass(test);
  const searchText = [
    ...test.titlePath,
    test.file,
    ...test.attempts.flatMap((attempt) => stepTitles(attempt.steps)),
  ]
    .join(' ')
    .toLowerCase();
  const annotations = test.annotations
    .map((annotation) => `<li><strong>${escapeHtml(annotation.type)}</strong>${annotation.description ? `: ${escapeHtml(annotation.description)}` : ''}</li>`)
    .join('');
  const totalDuration = test.attempts.reduce((sum, attempt) => sum + attempt.duration, 0);

  return `<article class="test-card" data-status="${status}" data-title="${escapeHtml(searchText)}"><details><summary class="test-summary"><span class="status status-${status}">${status.replace('-', ' ')}</span><span class="test-title">${escapeHtml(test.title)}</span><span class="test-duration">${formatDuration(totalDuration)}</span></summary><div class="test-content"><p class="breadcrumb">${escapeHtml(test.titlePath.join(' › '))}</p><div class="metadata"><span>${escapeHtml(test.file)}:${test.line}:${test.column}</span><span>Project: ${escapeHtml(test.project || 'Default')}</span><span>Expected: ${escapeHtml(test.expectedStatus)}</span><span>Timeout: ${formatDuration(test.timeout)}</span></div>${test.tags.length ? `<p class="tags">${test.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join('')}</p>` : ''}${annotations ? `<section><h4>Annotations</h4><ul>${annotations}</ul></section>` : ''}${test.attempts.map(renderAttempt).join('')}</div></details></article>`;
}

function claimLetterCase(test: ReportTest): ClaimLetterCaseData | undefined {
  const annotation = test.annotations.find(
    (item) => item.type === 'claim-letter-test-case',
  );
  if (!annotation?.description) return undefined;

  const data = JSON.parse(annotation.description) as Partial<ClaimLetterCaseData>;
  if (
    typeof data.id !== 'string' ||
    typeof data.templateId !== 'string' ||
    typeof data.templateName !== 'string' ||
    typeof data.ruleId !== 'string' ||
    typeof data.ruleName !== 'string' ||
    !Array.isArray(data.fields) ||
    typeof data.product !== 'string' ||
    typeof data.testData !== 'string' ||
    typeof data.expectedResult !== 'string' ||
    typeof data.negative !== 'boolean'
  ) {
    throw new Error(`Invalid claim-letter report metadata for "${test.title}".`);
  }
  return data as ClaimLetterCaseData;
}

function findAttachment(
  tests: ReportTest[],
  attachmentName: string,
): ReportAttachment | undefined {
  const findInSteps = (steps: ReportStep[]): ReportAttachment | undefined => {
    for (const step of steps) {
      const attachment = step.attachments.find((item) => item.name === attachmentName);
      if (attachment) return attachment;
      const nested = findInSteps(step.steps);
      if (nested) return nested;
    }
    return undefined;
  };

  for (const test of tests) {
    for (const attempt of test.attempts) {
      const attachment = attempt.attachments.find(
        (item) => item.name === attachmentName,
      );
      if (attachment) return attachment;
      const nested = findInSteps(attempt.steps);
      if (nested) return nested;
    }
  }
  return undefined;
}

function findFirstTestCasePdfScreenshot(
  tests: ReportTest[],
): ReportAttachment | undefined {
  for (const test of tests) {
    const data = claimLetterCase(test);
    if (!data) continue;

    for (const attempt of test.attempts) {
      const attachment = attempt.attachments.find(
        (item) =>
          item.name.startsWith(`${data.id}-`) &&
          item.name.endsWith('-pdf-screenshot.png'),
      );
      if (attachment) return attachment;
    }
  }
  return undefined;
}

function failedFields(test: ReportTest, data: ClaimLetterCaseData): string {
  const errors = test.attempts.flatMap((attempt) => attempt.errors).join('\n');
  const failedIds = new Set(errors.match(/\bF\d{2}\b/g) ?? []);
  const matches = data.fields.filter((field) => failedIds.has(field.id));
  const unknownIds = [...failedIds].filter(
    (id) => !data.fields.some((field) => field.id === id),
  );
  const names = [
    ...matches.map((field) => `${field.id} - ${field.name}`),
    ...unknownIds,
  ];

  if (names.length) return names.map(escapeHtml).join('<br>');
  return outcomeClass(test) === 'failed'
    ? 'No field ID identified; see failure details'
    : '—';
}

function renderCasePdfScreenshots(test: ReportTest, data: ClaimLetterCaseData): string {
  const screenshots = test.attempts
    .flatMap((attempt) => attempt.attachments)
    .filter(
      (attachment) =>
        attachment.name.startsWith(`${data.id}-`) &&
        attachment.name.endsWith('-pdf-screenshot.png'),
    );

  if (screenshots.length === 0) {
    return outcomeClass(test) === 'failed'
      ? 'Failed PDF screenshot unavailable'
      : '—';
  }

  return `<div class="case-pdf-screenshots">${screenshots
    .map((attachment) => {
      const sourceName = attachment.name
        .slice(data.id.length + 1)
        .replace(/-pdf-screenshot\.png$/i, '')
        .replace(/-/g, ' ');
      const label = escapeHtml(sourceName);
      if (attachment.error || !attachment.dataUrl) {
        return `<span class="attachment-error">${label}: ${escapeHtml(attachment.error ?? 'Screenshot data is unavailable.')}</span>`;
      }

      return `<a class="screenshot-link" href="${attachment.dataUrl}" target="_blank" rel="noreferrer">View ${label}</a>`;
    })
    .join('')}</div>`;
}

function functionalDifference(test: ReportTest): FunctionalDifferenceData | undefined {
  const annotation = test.annotations.find(
    (item) => item.type === 'functional-difference',
  );
  if (!annotation?.description) return undefined;

  try {
    return JSON.parse(annotation.description) as FunctionalDifferenceData;
  } catch {
    return undefined;
  }
}

function renderFunctionalDifference(test: ReportTest): string {
  const difference = functionalDifference(test);
  if (!difference) return '';

  const ruleMismatch =
    difference.expectedRuleResult !== undefined &&
    difference.actualRuleResult !== undefined &&
    difference.expectedRuleResult !== difference.actualRuleResult;
  const fieldRows = difference.fields
    .map((field) => {
      const xmlMismatch =
        field.expectedXmlValue !== field.actualXmlValue;
      const pdfMismatch = Object.values(field.pdfMatches).some(
        (matched) => !matched,
      );
      if (!xmlMismatch && !pdfMismatch) return '';
      return `<tr><td>${escapeHtml(field.id)} · ${escapeHtml(field.name)}</td><td>XML: ${escapeHtml(field.expectedXmlValue)} / PDF: ${escapeHtml(field.expectedPrintedText)}</td><td>XML: ${escapeHtml(field.actualXmlValue)} / PDF match: ${pdfMismatch ? 'NO' : 'YES'}</td></tr>`;
    })
    .join('');
  const outputRows = difference.expectedOutputText
    ? Object.entries(difference.expectedOutputPdfMatches)
        .map(([pdfLabel, matched]) => `<tr><td>Expected output</td><td>${escapeHtml(difference.expectedOutputText ?? '')}</td><td>${escapeHtml(pdfLabel)}: ${matched ? 'Found' : 'Not found'}</td></tr>`)
        .join('')
    : '';
  if (!ruleMismatch && !fieldRows && !outputRows) return '';

  return `<details class="functional-difference"><summary>Expected vs actual</summary><table><thead><tr><th>Check</th><th>Expected</th><th>Actual / Difference</th></tr></thead><tbody>${ruleMismatch ? `<tr><td>Business rule ${escapeHtml(difference.ruleId)}</td><td>${escapeHtml(difference.expectedRuleResult ?? 'N/A')}</td><td>${escapeHtml(difference.actualRuleResult ?? 'N/A')}</td></tr>` : ''}${fieldRows}${outputRows}</tbody></table></details>`;
}

function renderClaimLetterCaseRow(test: ReportTest): string {
  const data = claimLetterCase(test);
  if (!data) return '';

  const status = outcomeClass(test);
  const errors = test.attempts.flatMap((attempt) => attempt.errors);
  const failureDetails = errors.length
    ? `<details class="failure-details"><summary>View failure details</summary>${errors.map((error) => `<pre class="error">${escapeHtml(error)}</pre>`).join('')}</details>`
    : '—';
  const fields = data.fields
    .map((field) => `<span class="field-chip">${escapeHtml(field.id)} · ${escapeHtml(field.name)}</span>`)
    .join(' ');

  return `<tr>
    <td><strong>${escapeHtml(data.id)}</strong><span class="cell-subtitle">${escapeHtml(data.ruleName)}</span></td>
    <td><strong>${escapeHtml(data.templateId)}</strong><span class="cell-subtitle">${escapeHtml(data.product)}</span></td>
    <td><strong>${escapeHtml(data.ruleId)} · ${escapeHtml(data.ruleName)}</strong><div class="mapped-fields">${fields}</div></td>
    <td><span class="negative-badge ${data.negative ? 'is-negative' : 'is-positive'}">${data.negative ? 'Negative' : 'Positive'}</span></td>
    <td><details class="expected-result"><summary>Expected behavior</summary><p>${escapeHtml(data.expectedResult)}</p><p><strong>Input scenario:</strong> ${escapeHtml(data.testData)}</p></details></td>
    <td><span class="status status-${status}">${status.replace('-', ' ')}</span></td>
    <td>${failedFields(test, data)}${renderFunctionalDifference(test)}${errors.length ? `<div class="failure-in-cell">${failureDetails}</div>` : ''}</td>
    <td>${renderCasePdfScreenshots(test, data)}</td>
  </tr>`;
}

function renderReport(
  tests: ReportTest[],
  run: FullResult,
  globalErrors: string[],
): string {
  const scenarioTests = tests.filter((test) => claimLetterCase(test));
  const technicalTests = tests.filter((test) => !claimLetterCase(test));
  const scenarioStats = {
    passed: scenarioTests.filter((test) => outcomeClass(test) === 'passed').length,
    failed: scenarioTests.filter((test) => outcomeClass(test) === 'failed').length,
    negative: scenarioTests.filter((test) => claimLetterCase(test)?.negative).length,
  };
  const statusClass = run.status === 'passed' ? 'passed' : 'failed';
  const renderedCases = scenarioTests.map(renderClaimLetterCaseRow).join('');
  const renderedTests = technicalTests.map(renderTest).join('');
  const renderedErrors = globalErrors.length
    ? `<section class="global-errors"><h2>Run-level errors</h2>${globalErrors.map((error) => `<pre class="error">${escapeHtml(error)}</pre>`).join('')}</section>`
    : '';
  const candidateScreenshot = findAttachment(tests, 'candidate-pdf-screenshot.png');
  const scripturaScreenshot = findAttachment(tests, 'scriptura-pdf-screenshot.png');
  const screenshot =
    candidateScreenshot ??
    scripturaScreenshot ??
    findFirstTestCasePdfScreenshot(tests);
  const screenshotTitle =
    candidateScreenshot || scripturaScreenshot
      ? 'PDF field-mapping screenshot'
      : 'Failed testcase PDF screenshot';
  const screenshotDescription =
    candidateScreenshot || scripturaScreenshot
      ? 'The image is rendered from a claim-letter PDF and includes all pages captured for this run.'
      : 'The first failed testcase PDF is shown here. Use the screenshot links in each testcase row to view its PDFs.';
  const screenshotMarkup = screenshot?.dataUrl
    ? `<a href="${screenshot.dataUrl}" target="_blank" rel="noreferrer"><img src="${screenshot.dataUrl}" alt="${escapeHtml(screenshot.name)}"></a><p>${escapeHtml(screenshot.name)} · click to open full size</p>`
    : `<p class="attachment-error">${escapeHtml(screenshot?.error ?? 'PDF mapping screenshot was not attached to this run.')}</p>`;
  const technicalSection = renderedTests
    ? `<details class="technical-results"><summary>Technical validation details (${technicalTests.length} checks)</summary><div class="toolbar"><input id="search" type="search" placeholder="Search checks, steps, or files" aria-label="Search technical checks"><select id="status-filter" aria-label="Filter by status"><option value="all">All statuses</option><option value="passed">Passed</option><option value="failed">Failed</option><option value="flaky">Flaky</option><option value="skipped">Skipped</option><option value="expected-failure">Expected failures</option></select></div><section class="test-list" id="test-list">${renderedTests}</section><div id="empty-state">No checks match this filter.</div></details>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Claims Letter Validation - Stakeholder Report</title>
  <style>
    :root{font-family:Inter,"Segoe UI",Arial,sans-serif;color:#172033;background:#f3f6fb;font-synthesis:none}
    *{box-sizing:border-box}body{margin:0}header{background:#101a35;color:#fff;padding:28px max(24px,calc((100vw - 1200px)/2));border-bottom:4px solid #61d5b5}
    header h1{margin:0;font-size:25px}header p{margin:8px 0 0;color:#bdc8dc}.container{max-width:1200px;margin:26px auto;padding:0 20px}
    .run-status{display:inline-block;margin-top:16px;padding:6px 12px;border-radius:20px;text-transform:uppercase;font-size:12px;font-weight:700;letter-spacing:.08em}
    .run-status.passed{background:#d7f8e9;color:#08734a}.run-status.failed{background:#ffe0e0;color:#a21c2c}
    .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:20px 0}
    .stat,.panel{background:#fff;border:1px solid #e0e6f0;border-radius:12px;box-shadow:0 3px 12px #1720330b}
    .stat{padding:16px}.stat strong{display:block;font-size:25px}.stat span{color:#66728a;font-size:13px}
    .toolbar{display:flex;gap:12px;flex-wrap:wrap;margin:22px 0}.toolbar input{flex:1;min-width:220px}
    input,select{border:1px solid #cbd4e2;border-radius:8px;padding:10px 12px;background:#fff;color:#172033}
    .test-list{display:grid;gap:12px}.test-card{background:#fff;border:1px solid #e0e6f0;border-radius:12px;overflow:hidden}
    .test-card[hidden]{display:none}.test-summary{display:flex;align-items:center;gap:12px;padding:16px;cursor:pointer;list-style:none}
    .test-summary::-webkit-details-marker{display:none}.test-title{font-weight:650;flex:1}.test-duration,.metadata,.step-meta{color:#69758c;font-size:12px}
    .status{font-size:11px;font-weight:750;text-transform:uppercase;padding:5px 8px;border-radius:6px;white-space:nowrap}
    .status-passed{background:#d7f8e9;color:#08734a}.status-failed{background:#ffe0e0;color:#a21c2c}
    .status-flaky{background:#fff0c2;color:#8a5a00}.status-skipped{background:#e8ebf1;color:#566074}
    .status-expected-failure{background:#dcecff;color:#1c5792}.test-content{border-top:1px solid #edf0f5;padding:16px 20px}
    .breadcrumb{color:#56637b;margin:0 0 12px}.metadata{display:flex;gap:8px 18px;flex-wrap:wrap}
    .tags span{display:inline-block;background:#eef2f8;padding:4px 8px;border-radius:5px;font-size:12px;margin-right:6px}
    h2{font-size:18px}h4{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#53617a;margin:18px 0 8px}
    .attempt{border:1px solid #e4e9f1;border-radius:8px;margin-top:14px}.attempt>summary{padding:11px 13px;cursor:pointer;font-weight:600}
    .attempt-content{padding:0 14px 14px}.steps{padding-left:22px}.step{padding:7px 0}.step-heading{display:flex;justify-content:space-between;gap:12px}
    .step-failed>.step-heading{color:#a21c2c}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f6fa;padding:12px;border-radius:7px;font:12px/1.5 Consolas,monospace}
    pre.error,.attachment-error{background:#fff0f0;color:#9c1a28}.attachments{display:flex;gap:14px;flex-wrap:wrap}
    .image-attachment{margin:8px 0;padding:8px;border:1px solid #e0e6f0;border-radius:8px;background:#f7f9fc;max-width:min(100%,560px)}
    .image-attachment img{display:block;max-width:100%;max-height:520px;object-fit:contain}.image-attachment figcaption{font-size:12px;color:#58657d;padding-top:7px}
    .text-attachment,.file-attachment{display:block;margin:8px 0}.text-attachment pre{max-height:420px;overflow:auto}
    .file-attachment{padding:9px 12px;border:1px solid #dce3ed;border-radius:7px;color:#175ea8}
    .file-attachment span{float:right;color:#66728a}.global-errors{margin:20px 0;padding:16px;background:#fff;border:1px solid #f0caca;border-radius:10px}
    #empty-state{display:none;padding:26px;text-align:center;color:#69758c;background:#fff;border-radius:10px}
    .scenario-intro{color:#56637b;line-height:1.55}.case-table-wrap{overflow:auto;background:#fff;border:1px solid #e0e6f0;border-radius:12px;box-shadow:0 3px 12px #1720330b}
    .case-table{border-collapse:collapse;width:100%;min-width:1000px;table-layout:fixed;font-size:12px}.case-table th{position:sticky;top:0;background:#eaf0f8;color:#35415a;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.04em}
    .case-table th:nth-child(1){width:12%}.case-table th:nth-child(2){width:11%}.case-table th:nth-child(3){width:18%}.case-table th:nth-child(4){width:9%}.case-table th:nth-child(5){width:19%}.case-table th:nth-child(6){width:8%}.case-table th:nth-child(7){width:13%}.case-table th:nth-child(8){width:10%}
    .case-table th,.case-table td{padding:9px;border-bottom:1px solid #e6ebf2;vertical-align:top;overflow-wrap:anywhere}.case-table tbody tr:last-child td{border-bottom:0}
    .cell-subtitle{display:block;color:#69758c;font-size:12px;margin-top:4px}.field-chip{display:inline-block;background:#eef2f8;border-radius:5px;padding:4px 6px;margin:2px;white-space:normal}.mapped-fields{margin-top:5px}
    .negative-badge{display:inline-block;border-radius:12px;padding:4px 8px;font-size:11px;font-weight:700}.is-negative{background:#fff0c2;color:#8a5a00}.is-positive{background:#dcecff;color:#1c5792}
    .expected-result summary,.failure-details summary,.functional-difference summary{cursor:pointer;color:#175ea8;font-weight:600}.expected-result p{max-width:320px;line-height:1.5}.failure-details{min-width:150px;max-width:300px}.failure-in-cell{margin-top:6px}.functional-difference{margin-top:8px}.functional-difference table{width:100%;border-collapse:collapse;margin-top:6px}.functional-difference th,.functional-difference td{border:1px solid #d9dee7;padding:5px;text-align:left;vertical-align:top;font-size:12px}
    .screenshot-link{display:inline-block;padding:7px 9px;border-radius:6px;background:#e5f4f0;color:#08734a;text-decoration:none;font-weight:650}
    .case-pdf-screenshots{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
    .pdf-evidence{display:flex;align-items:flex-start;gap:18px;margin:20px 0;padding:18px;background:#fff;border:1px solid #e0e6f0;border-radius:12px}.pdf-evidence img{max-width:260px;max-height:300px;object-fit:contain;border:1px solid #dce3ed;border-radius:6px;background:#fff}.pdf-evidence p{color:#66728a;font-size:13px}
    .technical-results{margin-top:24px;background:#fff;border:1px solid #e0e6f0;border-radius:12px;padding:16px}.technical-results>summary{cursor:pointer;font-weight:700}
    @media(max-width:600px){header{padding:22px 18px}.container{padding:0 12px}.test-summary{align-items:flex-start}.test-duration{display:none}.step-heading{display:block}.step-meta{display:block;margin-top:3px}}
  </style>
</head>
<body>
  <header>
    <h1>Claims Letter Validation - Stakeholder Report</h1>
    <p>Execution report · ${escapeHtml(run.startTime.toLocaleString())} · ${formatDuration(run.duration)}</p>
    <span class="run-status ${statusClass}">${escapeHtml(run.status)}</span>
  </header>
  <main class="container">
    <section class="stats" aria-label="Run summary">
      <div class="stat"><strong>${scenarioTests.length}</strong><span>Scenario cases</span></div>
      <div class="stat"><strong>${scenarioStats.passed}</strong><span>Scenario cases passed</span></div>
      <div class="stat"><strong>${scenarioStats.failed}</strong><span>Scenario cases failed</span></div>
      <div class="stat"><strong>${scenarioStats.negative}</strong><span>Negative scenarios</span></div>
      <div class="stat"><strong>${technicalTests.length}</strong><span>Technical checks</span></div>
    </section>
    ${renderedErrors}
    <section class="pdf-evidence" id="pdf-mapping-evidence">
      <div><h2>${screenshotTitle}</h2>${screenshotMarkup}</div>
      <p>${screenshotDescription}</p>
    </section>
    <section aria-labelledby="case-results-heading">
      <h2 id="case-results-heading">Test case results</h2>
      <p class="scenario-intro">Functional scope: requirements/workbook compliance, rule behavior, positive and negative branches, XML and PDF input/output accuracy, workbook/XML/PDF integration consistency, and expected-versus-actual mismatch reporting. Each row shows the template and product scenario, business rule, fields covered, expected behavior, positive or negative coverage, execution status, and failed values.</p>
      <div class="case-table-wrap"><table class="case-table">
        <thead><tr><th>Test case / scenario</th><th>Template / product</th><th>Business rule / fields mapped</th><th>Coverage</th><th>Expected result and input</th><th>Pass / fail</th><th>Failed field(s) / details</th><th>Failed PDF screenshot(s)</th></tr></thead>
        <tbody>${renderedCases || '<tr><td colspan="8">No Excel-driven test cases were recorded in this run.</td></tr>'}</tbody>
      </table></div>
    </section>
    ${technicalSection}
  </main>
  <script>
    const cards = [...document.querySelectorAll('.test-card')];
    const search = document.querySelector('#search');
    const status = document.querySelector('#status-filter');
    const empty = document.querySelector('#empty-state');
    if (search && status && empty) {
      function filterTests() {
        const query = search.value.trim().toLowerCase();
        const selectedStatus = status.value;
        let visible = 0;
        for (const card of cards) {
          const matches = card.dataset.title.includes(query) &&
            (selectedStatus === 'all' || card.dataset.status === selectedStatus);
          card.hidden = !matches;
          if (matches) visible += 1;
        }
        empty.style.display = visible ? 'none' : 'block';
      }
      search.addEventListener('input', filterTests);
      status.addEventListener('change', filterTests);
    }
  </script>
</body>
</html>`;
}

export default class LocalHtmlReporter implements Reporter {
  private readonly records = new Map<string, TestRecord>();
  private readonly globalErrors: string[] = [];
  private reportPath = resolve(process.cwd(), 'custom-report', 'index.html');

  onBegin(_config: FullConfig, suite: Suite): void {
    this.reportPath = resolve(process.cwd(), 'custom-report', 'index.html');
    for (const test of suite.allTests()) {
      this.records.set(test.id, { test, attempts: [] });
    }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    let record = this.records.get(test.id);
    if (!record) {
      record = { test, attempts: [] };
      this.records.set(test.id, record);
    }

    record.attempts.push({
      status: result.status,
      retry: result.retry,
      duration: result.duration,
      startTime: result.startTime.toISOString(),
      workerIndex: result.workerIndex,
      errors: result.errors.map((error) => errorText(error) ?? 'Unknown test error'),
      stdout: outputText(result.stdout),
      stderr: outputText(result.stderr),
      attachments: result.attachments.map(sourceAttachment),
      steps: result.steps.map(reportStep),
    });
  }

  onError(error: TestError): void {
    this.globalErrors.push(errorText(error) ?? 'Unknown run-level error');
  }

  async onEnd(result: FullResult): Promise<void> {
    const tests: ReportTest[] = [];
    for (const { test, attempts } of this.records.values()) {
      const hydrateStep = async (step: PendingStep): Promise<ReportStep> => ({
        ...step,
        attachments: await Promise.all(step.attachments.map(hydrateAttachment)),
        steps: await Promise.all(step.steps.map(hydrateStep)),
      });
      const hydratedAttempts = await Promise.all(
        attempts.map(async (attempt): Promise<ReportAttempt> => {
          const [attachments, steps] = await Promise.all([
            Promise.all(attempt.attachments.map(hydrateAttachment)),
            Promise.all(attempt.steps.map(hydrateStep)),
          ]);
          return {
            ...attempt,
            attachments,
            steps: removeDuplicateStepAttachments(steps, attachments),
          };
        }),
      );

      tests.push({
        id: test.id,
        title: test.title,
        titlePath: test.titlePath(),
        file: test.location.file,
        line: test.location.line,
        column: test.location.column,
        project: test.parent.project()?.name ?? '',
        expectedStatus: test.expectedStatus,
        timeout: test.timeout,
        tags: test.tags,
        annotations: test.annotations.map(({ type, description }) => ({ type, description })),
        outcome: test.outcome(),
        attempts: hydratedAttempts,
      });
    }

    const html = renderReport(tests, result, this.globalErrors);
    await mkdir(dirname(this.reportPath), { recursive: true });
    await writeFile(this.reportPath, html, 'utf8');
    console.log(`Custom HTML report written to ${this.reportPath}`);
  }

  printsToStdio(): boolean {
    return false;
  }
}
