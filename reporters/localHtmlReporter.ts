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

function renderReport(
  tests: ReportTest[],
  run: FullResult,
  globalErrors: string[],
): string {
  const stats = {
    passed: tests.filter((test) => outcomeClass(test) === 'passed').length,
    failed: tests.filter((test) => outcomeClass(test) === 'failed').length,
    flaky: tests.filter((test) => outcomeClass(test) === 'flaky').length,
    skipped: tests.filter((test) => outcomeClass(test) === 'skipped').length,
    expectedFailures: tests.filter((test) => outcomeClass(test) === 'expected-failure').length,
  };
  const statusClass = run.status === 'passed' ? 'passed' : 'failed';
  const renderedTests = tests.map(renderTest).join('');
  const renderedErrors = globalErrors.length
    ? `<section class="global-errors"><h2>Run-level errors</h2>${globalErrors.map((error) => `<pre class="error">${escapeHtml(error)}</pre>`).join('')}</section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Playwright Data Validation - Test Report</title>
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
    @media(max-width:600px){header{padding:22px 18px}.container{padding:0 12px}.test-summary{align-items:flex-start}.test-duration{display:none}.step-heading{display:block}.step-meta{display:block;margin-top:3px}}
  </style>
</head>
<body>
  <header>
    <h1>Playwright Data Validation</h1>
    <p>Execution report · ${escapeHtml(run.startTime.toLocaleString())} · ${formatDuration(run.duration)}</p>
    <span class="run-status ${statusClass}">${escapeHtml(run.status)}</span>
  </header>
  <main class="container">
    <section class="stats" aria-label="Run summary">
      <div class="stat"><strong>${tests.length}</strong><span>Total tests</span></div>
      <div class="stat"><strong>${stats.passed}</strong><span>Passed</span></div>
      <div class="stat"><strong>${stats.failed}</strong><span>Failed</span></div>
      <div class="stat"><strong>${stats.flaky}</strong><span>Flaky</span></div>
      <div class="stat"><strong>${stats.skipped}</strong><span>Skipped</span></div>
      <div class="stat"><strong>${stats.expectedFailures}</strong><span>Expected failures</span></div>
    </section>
    ${renderedErrors}
    <div class="toolbar">
      <input id="search" type="search" placeholder="Search tests, steps, or file names" aria-label="Search tests">
      <select id="status-filter" aria-label="Filter by status">
        <option value="all">All statuses</option><option value="passed">Passed</option>
        <option value="failed">Failed</option><option value="flaky">Flaky</option>
        <option value="skipped">Skipped</option><option value="expected-failure">Expected failures</option>
      </select>
    </div>
    <section class="test-list" id="test-list">${renderedTests}</section>
    <div id="empty-state">No tests match this filter.</div>
  </main>
  <script>
    const cards = [...document.querySelectorAll('.test-card')];
    const search = document.querySelector('#search');
    const status = document.querySelector('#status-filter');
    const empty = document.querySelector('#empty-state');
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
