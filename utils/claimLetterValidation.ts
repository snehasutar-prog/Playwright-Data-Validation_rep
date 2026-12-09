import { chromium, expect, test, type Browser, type TestInfo } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  extractClaimLetterTestCases,
  extractExcelSchema,
  type BusinessRule,
  type ClaimLetterTestCase,
  type DataField,
} from './excelSchema';
import {
  comparePdfPages,
  extractPdfPages,
  getPdfTextLines,
  type PdfComparisonReport,
  type PdfPageText,
} from './pdfComparison';
import {
  evaluateBusinessRule,
  loadXml,
  readXmlField,
} from './xmlValidation';

const projectRoot = resolve(__dirname, '..');
const envFilePath = resolve(projectRoot, '.env');
if (existsSync(envFilePath)) {
  process.loadEnvFile(envFilePath);
}

const dataPacksRoot = resolve(projectRoot, 'data_pack');
const availableDataPackNames = readdirSync(dataPacksRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort((left, right) => left.localeCompare(right));
const configuredDataPackName = process.env.CLAIM_DATA_PACK?.trim();
const requestedDataPackName =
  configuredDataPackName && configuredDataPackName.toLowerCase() !== 'all'
    ? configuredDataPackName
    : undefined;

if (availableDataPackNames.length === 0) {
  throw new Error(`No data-pack directories were found in ${dataPacksRoot}.`);
}

if (requestedDataPackName && !availableDataPackNames.includes(requestedDataPackName)) {
  throw new Error(
    `Data pack "${requestedDataPackName}" was not found in ${dataPacksRoot}. Available packs: ${availableDataPackNames.join(', ')}.`,
  );
}

export const selectedDataPackNames = requestedDataPackName
  ? [requestedDataPackName]
  : availableDataPackNames;

if (
  selectedDataPackNames.length > 1 &&
  (process.env.SCRIPTURA_PDF || process.env.ELAB_PDF)
) {
  throw new Error(
    'PDF path overrides require CLAIM_DATA_PACK to select the matching data pack.',
  );
}

interface ValidationData {
  scripturaPdfPath: string;
  candidatePdfPath: string;
  ruleEvidence: Map<string, RegExp>;
  fields: DataField[];
  rules: BusinessRule[];
  testCases: ClaimLetterTestCase[];
  xml: Awaited<ReturnType<typeof loadXml>>;
  pdfPages: PdfPageText[];
  pdfText: string;
  testCasePdfs: Array<{
    label: string;
    key: string;
    path: string;
    text: string;
    pages: PdfPageText[];
  }>;
}

let ruleEvidencePromise: Promise<Map<string, RegExp>> | undefined;

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readRuleEvidenceConfig(): Promise<Map<string, RegExp>> {
  const configPath = resolve(projectRoot, 'config/rule-evidence.json');
  const contents = await readFile(configPath, 'utf8');
  let config: unknown;

  try {
    config = JSON.parse(contents) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not parse rule evidence config "${configPath}": ${detail}`);
  }

  if (!isJsonRecord(config)) {
    throw new Error(`Rule evidence config "${configPath}" must contain a JSON object.`);
  }

  const evidenceByRuleName = new Map<string, RegExp>();
  for (const [name, rawEvidence] of Object.entries(config)) {
    if (!isJsonRecord(rawEvidence)) {
      throw new Error(`Rule evidence for "${name}" must be an object.`);
    }

    if (
      typeof rawEvidence.pattern !== 'string' ||
      (rawEvidence.flags !== undefined && typeof rawEvidence.flags !== 'string')
    ) {
      throw new Error(
        `Rule evidence for "${name}" must define a string pattern and optional string flags.`,
      );
    }

    const normalizedName = name.trim().toLowerCase();
    if (!normalizedName || evidenceByRuleName.has(normalizedName)) {
      throw new Error(`Rule evidence name "${name}" is empty or duplicated.`);
    }

    const flags = rawEvidence.flags ?? '';
    if (/[gy]/.test(flags)) {
      throw new Error(`Rule evidence for "${name}" cannot use stateful g or y flags.`);
    }

    try {
      evidenceByRuleName.set(normalizedName, new RegExp(rawEvidence.pattern, flags));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid rule evidence pattern for "${name}": ${detail}`);
    }
  }

  return evidenceByRuleName;
}

function loadRuleEvidenceConfig(): Promise<Map<string, RegExp>> {
  if (!ruleEvidencePromise) {
    ruleEvidencePromise = readRuleEvidenceConfig();
  }
  return ruleEvidencePromise;
}

const validationDataByPack = new Map<string, ValidationData>();

function getValidationData(dataPackName: string): ValidationData {
  const validationData = validationDataByPack.get(dataPackName);
  if (!validationData) {
    throw new Error(`Validation data for "${dataPackName}" was not initialized.`);
  }
  return validationData;
}

export function getClaimLetterTestCase(
  dataPackName: string,
  testCaseId: string,
): ClaimLetterTestCase {
  const { testCases } = getValidationData(dataPackName);
  const normalizedTestCaseId = testCaseId.trim().toUpperCase();
  const testCase = testCases.find(
    (item) => item.id.trim().toUpperCase() === normalizedTestCaseId,
  );

  if (!testCase) {
    throw new Error(
      `Testcase "${testCaseId}" was not found in Test_Cases.xlsx. Available testcases: ${testCases.map((item) => item.id).join(', ')}.`,
    );
  }

  return testCase;
}

async function getDataPackPaths(dataPackName: string): Promise<{
  fields: string;
  rules: string;
  xml: string;
  scripturaPdf: string;
  candidatePdf: string;
}> {
  const packEntries = await readdir(dataPacksRoot, { withFileTypes: true });
  const availablePacks = packEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  if (!availablePacks.includes(dataPackName)) {
    throw new Error(
      `Data pack "${dataPackName}" was not found in ${dataPacksRoot}. Available packs: ${availablePacks.join(', ')}.`,
    );
  }

  const packRoot = resolve(dataPacksRoot, dataPackName);
  const packEntriesInDirectory = await readdir(packRoot, { withFileTypes: true });
  const xmlDirectories = packEntriesInDirectory.filter(
    (entry) => entry.isDirectory() && entry.name.toLowerCase().endsWith('_xml'),
  );
  if (xmlDirectories.length !== 1) {
    throw new Error(
      `Expected one *_xml directory in data pack "${dataPackName}", found ${xmlDirectories.length}.`,
    );
  }

  return {
    fields: resolve(packRoot, 'Data_Fields.xlsx'),
    rules: resolve(packRoot, 'Business_Rules.xlsx'),
    xml: resolve(packRoot, xmlDirectories[0].name, 'Claim_Letter_Data.xml'),
    scripturaPdf: resolve(
      projectRoot,
      process.env.SCRIPTURA_PDF ??
        `Test Output/Scriptura Outputs/Sc_${dataPackName} claim letter pdf/Claim_Settlement_Letter_Scriptura.pdf`,
    ),
    candidatePdf: resolve(
      projectRoot,
      process.env.ELAB_PDF ??
        `Test Output/Smart IQ Outputs/Sm_${dataPackName}_output_pdf/Claim_Settlement_Letter_ANNOTATED_smartIQ.pdf`,
    ),
  };
}

function normalizeFieldName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function resolveRulePdfText(
  rule: BusinessRule,
  result: boolean,
  data: ValidationData,
): string | undefined {
  const outcome = result ? rule.whenTrue : rule.whenFalse;
  const quotedTemplate = outcome.match(/["“]([^"”]+)["”]/)?.[1];
  if (!quotedTemplate) {
    return outcome.match(/^(.+?\s+Insurance)(?:\s+letterhead\b.*)?$/i)?.[1];
  }

  return quotedTemplate.replace(/<([^>]+)>/g, (_placeholder, fieldName: string) => {
    const normalizedName = normalizeFieldName(fieldName);
    const matchingFields = data.fields.filter(
      (field) => normalizeFieldName(field.name) === normalizedName,
    );
    if (matchingFields.length !== 1) {
      throw new Error(
        `Expected exactly one data field named "${fieldName}" for rule ${rule.id}; found ${matchingFields.length}.`,
      );
    }

    return readXmlField(data.xml, matchingFields[0]);
  });
}

function assertRulePdfOutcome(
  rule: BusinessRule,
  result: boolean,
  data: ValidationData,
  context: string,
  pdfText = data.pdfText,
  pdfLabel = 'PDF',
): void {
  const expectedText = resolveRulePdfText(rule, result, data);
  if (expectedText) {
    expect.soft(pdfText, `${context} expected ${pdfLabel} text`).toContain(expectedText);
    return;
  }

  const evidence = data.ruleEvidence.get(rule.name.trim().toLowerCase());
  if (!evidence) {
    throw new Error(
      `No PDF evidence check is defined for business rule "${rule.name}" (${rule.id}); add it to config/rule-evidence.json.`,
    );
  }
  if (result) {
    expect.soft(pdfText, `${context} expected ${pdfLabel} content`).toMatch(evidence);
  } else {
    expect
      .soft(pdfText, `${context} content should be hidden in ${pdfLabel}`)
      .not.toMatch(evidence);
  }
}

function softRuleCheck(rule: BusinessRule, dataPackName: string): void {
  const data = getValidationData(dataPackName);

  if (!['TRUE', 'FALSE'].includes(rule.resultWithDummyXml)) {
    throw new Error(
      `${rule.id} has invalid result "${rule.resultWithDummyXml}" in the workbook.`,
    );
  }

  const actualResult = evaluateBusinessRule(data.xml, rule);
  const expectedResult = rule.resultWithDummyXml === 'TRUE';
  expect.soft(actualResult, `${rule.id} XPath result`).toBe(expectedResult);

  const pdfState = rule.pdfState.toLowerCase();
  if (!['shown', 'hidden'].includes(pdfState)) {
    throw new Error(`${rule.id} has invalid PDF state "${rule.pdfState}".`);
  }
  const isShown = pdfState === 'shown';
  expect.soft(isShown, `${rule.id} workbook PDF outcome`).toBe(actualResult);
  const positions = getTestCasePdfPositions(
    data.testCases.filter((testCase) => testCase.ruleId === rule.id),
  );
  if (positions.length === 0) {
    assertRulePdfOutcome(rule, actualResult, data, rule.id);
    return;
  }
  for (const position of positions) {
    assertRulePdfOutcome(
      rule,
      actualResult,
      data,
      `${rule.id} ${position.description}`,
      getScopedPdfText(data.pdfPages, position),
      position.description,
    );
  }
}

export async function initializeDataPackValidation(dataPackName: string): Promise<void> {
  if (validationDataByPack.has(dataPackName)) return;

  const dataPackPaths = await getDataPackPaths(dataPackName);
  const testCasesPath = resolve(projectRoot, 'test_data/Test_Cases.xlsx');
  const testcasePdfPath = resolve(projectRoot, 'test_data/Claim_Settlement_Letter.pdf');
  const [
    { fields, rules },
    testCases,
    xml,
    pdfPages,
    testcasePdfPages,
    ruleEvidence,
  ] = await Promise.all([
    extractExcelSchema(dataPackPaths.fields, dataPackPaths.rules),
    extractClaimLetterTestCases(testCasesPath),
    loadXml(dataPackPaths.xml),
    extractPdfPages(dataPackPaths.scripturaPdf),
    extractPdfPages(testcasePdfPath),
    loadRuleEvidenceConfig(),
  ]);

  const pdfText = pdfPages.map((page) => page.text).join(' ');
  validationDataByPack.set(dataPackName, {
    scripturaPdfPath: dataPackPaths.scripturaPdf,
    candidatePdfPath: dataPackPaths.candidatePdf,
    ruleEvidence,
    fields,
    rules,
    testCases,
    xml,
    pdfPages,
    pdfText,
    testCasePdfs: [
      {
        label: 'Scriptura PDF',
        key: 'scriptura',
        path: dataPackPaths.scripturaPdf,
        text: pdfText,
        pages: pdfPages,
      },
      {
        label: 'test_data/Claim_Settlement_Letter.pdf',
        key: 'test-data',
        path: testcasePdfPath,
        text: testcasePdfPages.map((page) => page.text).join(' '),
        pages: testcasePdfPages,
      },
    ],
  });
}

function getQuotedText(value: string): string | undefined {
  return value.match(/["“]([^"”]+)["”]/)?.[1]?.trim();
}

type ExpectedResultArea = 'header-footer' | 'salutation' | 'document';

interface ExpectedResultPosition {
  area: ExpectedResultArea;
  pageNumber?: number;
  description: string;
}

function getExpectedResultPosition(expectedResult: string): ExpectedResultPosition {
  const mentionsHeader = /\bheader\b/i.test(expectedResult);
  const mentionsFooter = /\bfooter\b/i.test(expectedResult);
  const area: ExpectedResultArea =
    mentionsHeader && mentionsFooter
      ? 'header-footer'
      : /\bsalutation\b/i.test(expectedResult)
        ? 'salutation'
        : 'document';
  const pageNumber = expectedResult.match(/\bpage\s*(\d+)(?!\d)/i)?.[1];
  const areaDescription =
    area === 'header-footer'
      ? 'Header and Footer'
      : area === 'salutation'
        ? 'Salutation'
        : 'Entire PDF';
  const description = pageNumber
    ? `${areaDescription} (Page ${pageNumber})`
    : areaDescription;

  return {
    area,
    pageNumber: pageNumber ? Number(pageNumber) : undefined,
    description,
  };
}

function getTestCasePdfPositions(
  testCases: ClaimLetterTestCase[],
): ExpectedResultPosition[] {
  const positions = new Map<string, ExpectedResultPosition>();
  for (const testCase of testCases) {
    const position = getExpectedResultPosition(testCase.expectedResult);
    positions.set(`${position.area}:${position.pageNumber ?? 'all'}`, position);
  }
  return [...positions.values()];
}

function getScopedPdfLines(
  page: PdfPageText,
  position: ExpectedResultPosition,
): Array<{ text: string; y: number }> {
  if (position.pageNumber !== undefined && page.pageNumber !== position.pageNumber) {
    return [];
  }

  return getPdfTextLines(page).filter((line) => {
    if (position.area === 'header-footer') {
      return line.y >= page.height * 0.88 || line.y <= page.height * 0.08;
    }
    if (position.area === 'salutation') {
      return /^\s*dear\b/i.test(line.text);
    }
    return true;
  });
}

function getScopedPdfText(
  pages: PdfPageText[],
  position: ExpectedResultPosition,
): string {
  return pages
    .flatMap((page) => getScopedPdfLines(page, position))
    .map((line) => line.text)
    .join(' ');
}

function countScopedTextOccurrences(
  pages: PdfPageText[],
  expectedText: string,
  position: ExpectedResultPosition,
): number {
  return pages.reduce(
    (total, page) =>
      total +
      getScopedPdfLines(page, position).reduce(
        (pageTotal, line) => pageTotal + countTextOccurrences(line.text, expectedText),
        0,
      ),
    0,
  );
}

function countScopedEvidenceOccurrences(
  pages: PdfPageText[],
  evidence: RegExp,
  position: ExpectedResultPosition,
): number {
  return pages.reduce(
    (total, page) =>
      total +
      getScopedPdfLines(page, position).reduce(
        (pageTotal, line) =>
          pageTotal + countEvidenceOccurrences(line.text, evidence),
        0,
      ),
    0,
  );
}

function getTestCaseExpectedText(
  testCase: ClaimLetterTestCase,
  rule: BusinessRule,
  expectedRuleResult: boolean,
  data: ValidationData,
): string | undefined {
  const caseText = getQuotedText(testCase.expectedResult);
  return caseText && !/<[^>]+>/.test(caseText)
    ? caseText
    : resolveRulePdfText(rule, expectedRuleResult, data);
}

function countTextOccurrences(text: string, expectedText: string): number {
  if (!expectedText) return 0;

  let count = 0;
  let position = 0;
  while ((position = text.indexOf(expectedText, position)) !== -1) {
    count += 1;
    position += expectedText.length;
  }
  return count;
}

function countEvidenceOccurrences(text: string, evidence: RegExp): number {
  const globalEvidence = new RegExp(evidence.source, `${evidence.flags}g`);
  return [...text.matchAll(globalEvidence)].length;
}

function assertTestCasePdfOutcome(
  testCase: ClaimLetterTestCase,
  rule: BusinessRule,
  expectedRuleResult: boolean,
  data: ValidationData,
  pdfPages: PdfPageText[],
  pdfLabel: string,
  position: ExpectedResultPosition,
): boolean {
  const pdfText = getScopedPdfText(pdfPages, position);
  const expectedText = getTestCaseExpectedText(
    testCase,
    rule,
    expectedRuleResult,
    data,
  );

  if (expectedText) {
    const matches = pdfText.includes(expectedText);
    expect
      .soft(pdfText, `${testCase.id} expected text in ${pdfLabel}`)
      .toContain(expectedText);
    return matches;
  }

  const evidence = data.ruleEvidence.get(rule.name.trim().toLowerCase());
  if (!evidence) {
    throw new Error(
      `No PDF evidence check is defined for business rule "${rule.name}" (${rule.id}); add it to config/rule-evidence.json.`,
    );
  }
  const matches = evidence.test(pdfText);
  if (expectedRuleResult) {
    expect.soft(pdfText, `${testCase.id} expected ${pdfLabel} content`).toMatch(evidence);
    return matches;
  }

  expect
    .soft(pdfText, `${testCase.id} content should be hidden in ${pdfLabel}`)
    .not.toMatch(evidence);
  return !matches;
}

async function attachFailedTestCasePdfScreenshots(
  testCase: ClaimLetterTestCase,
  data: ValidationData,
  testInfo: TestInfo,
): Promise<void> {
  const executablePath = process.env.CHROME_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  try {
    for (const pdf of data.testCasePdfs) {
      await attachPdfScreenshot(
        browser,
        pdf.path,
        `${testCase.id}-${pdf.key}-pdf-screenshot.png`,
        testInfo,
      );
    }
  } finally {
    await browser.close();
  }
}

export async function validateClaimLetterTestCase(
  testCase: ClaimLetterTestCase,
  testInfo: TestInfo,
  dataPackName: string,
): Promise<void> {
  const data = getValidationData(dataPackName);
  const { fields, rules } = data;
  const expectedResultPosition = getExpectedResultPosition(testCase.expectedResult);
  let actualRuleResult: boolean | undefined;
  const fieldResults: Array<{
    id: string;
    name: string;
    fieldExists: boolean;
    mappingsMatch: boolean;
    expectedXmlValue: string;
    actualXmlValue: string;
    expectedPrintedText: string;
    pdfMatches: Record<string, boolean>;
    pdfOccurrences: Record<string, number>;
  }> = [];
  let expectedOutputText: string | undefined;
  const expectedOutputPdfMatches: Record<string, boolean> = {};
  const expectedOutputPdfPages: Record<string, number[]> = {};
  const expectedOutputPdfOccurrences: Record<string, number> = {};
  testInfo.annotations.push({
    type: 'claim-letter-test-case',
    description: JSON.stringify({
      id: testCase.id,
      templateId: testCase.templateId,
      templateName: testCase.templateName,
      ruleId: testCase.ruleId,
      ruleName: testCase.ruleName,
      fields: testCase.fieldIds.map((id, index) => ({
        id,
        name: testCase.fieldNames[index] ?? 'Unknown field',
      })),
      product: testCase.product.trim(),
      testData: testCase.testData,
      expectedResult: testCase.expectedResult,
      negative: /business rule is false/i.test(testCase.expectedResult),
    }),
  });

  const validationStep = test.step(
    `${testCase.id} - ${testCase.templateId} - ${testCase.ruleName} - ${testCase.product}`,
    async () => {
      expect.soft(testCase.id.trim(), 'testcase ID').not.toBe('');
      expect.soft(testCase.templateId.trim(), 'template ID').not.toBe('');
      expect.soft(testCase.product.trim(), 'product').not.toBe('');
      expect.soft(testCase.testData.trim(), 'test data description').not.toBe('');

      const rule = rules.find((item) => item.id === testCase.ruleId);
      expect.soft(rule, `${testCase.ruleId} exists in Business_Rules.xlsx`).toBeDefined();
      if (!rule) return;
      expect.soft(rule.name).toBe(testCase.ruleName);

      for (const [index, fieldId] of testCase.fieldIds.entries()) {
        const field = fields.find((item) => item.id === fieldId);
        expect.soft(field, `${fieldId} exists in Data_Fields.xlsx`).toBeDefined();
        if (!field) {
          fieldResults.push({
            id: fieldId,
            name: testCase.fieldNames[index] ?? 'Unknown field',
            fieldExists: false,
            mappingsMatch: false,
            expectedXmlValue: '',
            actualXmlValue: '',
            expectedPrintedText: '',
            pdfMatches: {},
            pdfOccurrences: {},
          });
          continue;
        }

        const mappingsMatch =
          normalizeFieldName(field.name) ===
            normalizeFieldName(testCase.fieldNames[index] ?? '') &&
          field.ruleIds.includes(rule.id) &&
          rule.fieldIds.includes(fieldId);
        expect
          .soft(normalizeFieldName(field.name))
          .toBe(normalizeFieldName(testCase.fieldNames[index] ?? ''));
        expect(field.ruleIds, `${fieldId} references ${rule.id}`).toContain(rule.id);
        expect(rule.fieldIds, `${rule.id} maps ${fieldId}`).toContain(fieldId);

        const xmlValue = readXmlField(data.xml, field);
        expect.soft(xmlValue, `${testCase.id} ${fieldId} XML value`).toBe(field.xmlValue);
        const pdfMatches: Record<string, boolean> = {};
        const pdfOccurrences: Record<string, number> = {};
        if (field.printedAs !== '-') {
          for (const pdf of data.testCasePdfs) {
            const scopedText = getScopedPdfText(pdf.pages, expectedResultPosition);
            const occurrences = countScopedTextOccurrences(
              pdf.pages,
              field.printedAs,
              expectedResultPosition,
            );
            pdfMatches[pdf.label] = occurrences > 0;
            pdfOccurrences[pdf.label] = occurrences;
            expect
              .soft(scopedText, `${testCase.id} ${fieldId} printed value in ${pdf.label} (${expectedResultPosition.description})`)
              .toContain(field.printedAs);
          }
        }
        fieldResults.push({
          id: fieldId,
          name: field.name,
          fieldExists: true,
          mappingsMatch,
          expectedXmlValue: field.xmlValue,
          actualXmlValue: xmlValue,
          expectedPrintedText: field.printedAs,
          pdfMatches,
          pdfOccurrences,
        });
      }

      expect
        .soft(testCase.fieldIds.length, `${testCase.id} must list a field ID`)
        .toBeGreaterThan(0);

      const expectedRuleResultMatch = testCase.expectedResult.match(
        /business rule is\s+(true|false)\b/i,
      );
      expect(
        expectedRuleResultMatch,
        `${testCase.id} must state whether its business rule is true or false`,
      ).not.toBeNull();
      if (!expectedRuleResultMatch) return;

      const expectedRuleResult = expectedRuleResultMatch[1].toUpperCase() === 'TRUE';
      actualRuleResult = evaluateBusinessRule(data.xml, rule);
      expect
        .soft(actualRuleResult, `${testCase.id} ${rule.id} XPath result`)
        .toBe(expectedRuleResult);
      expectedOutputText = getTestCaseExpectedText(
        testCase,
        rule,
        expectedRuleResult,
        data,
      );
      for (const pdf of data.testCasePdfs) {
        expectedOutputPdfMatches[pdf.label] = assertTestCasePdfOutcome(
          testCase,
          rule,
          expectedRuleResult,
          data,
          pdf.pages,
          pdf.label,
          expectedResultPosition,
        );
        const evidence = data.ruleEvidence.get(rule.name.trim().toLowerCase());
        expectedOutputPdfOccurrences[pdf.label] = expectedOutputText
          ? countScopedTextOccurrences(
              pdf.pages,
              expectedOutputText,
              expectedResultPosition,
            )
          : evidence
            ? countScopedEvidenceOccurrences(
                pdf.pages,
                evidence,
                expectedResultPosition,
              )
            : 0;
        expectedOutputPdfPages[pdf.label] = pdf.pages
          .filter((page) => {
            const scopedText = getScopedPdfText([page], expectedResultPosition);
            return expectedOutputText
              ? scopedText.includes(expectedOutputText)
              : expectedRuleResult && evidence
                ? evidence.test(scopedText)
                : false;
          })
          .map((page) => page.pageNumber);
      }
    },
  );

  try {
    await validationStep;
  } finally {
    const expectedRuleMatch = testCase.expectedResult.match(
      /business rule is\s+(true|false)\b/i,
    );
    const functionalDifference = {
      testCaseId: testCase.id,
      templateId: testCase.templateId,
      ruleId: testCase.ruleId,
      ruleName: testCase.ruleName,
      product: testCase.product,
      expectedResult: testCase.expectedResult,
      expectedRuleResult: expectedRuleMatch
        ? expectedRuleMatch[1].toUpperCase()
        : undefined,
      actualRuleResult: actualRuleResult === undefined
        ? undefined
        : actualRuleResult ? 'TRUE' : 'FALSE',
      expectedOutputText,
      expectedOutputLocation: expectedResultPosition.description,
      expectedOutputPdfMatches,
      expectedOutputPdfPages,
      expectedOutputPdfOccurrences,
      fields: fieldResults,
    };
    testInfo.annotations.push({
      type: 'functional-difference',
      description: JSON.stringify(functionalDifference),
    });
    await testInfo.attach(`${testCase.id}-functional-result.json`, {
      body: JSON.stringify(functionalDifference, null, 2),
      contentType: 'application/json',
    });
    if (testInfo.errors.length > 0) {
      await attachFailedTestCasePdfScreenshots(testCase, data, testInfo);
    }
  }
}

async function attachPdfScreenshot(
  browser: Browser,
  pdfPath: string,
  attachmentName: string,
  testInfo: TestInfo,
): Promise<void> {
  const [pdf, pdfJs, pdfWorker] = await Promise.all([
    readFile(pdfPath),
    readFile(resolve(projectRoot, 'node_modules/pdfjs-dist/build/pdf.mjs')),
    readFile(resolve(projectRoot, 'node_modules/pdfjs-dist/build/pdf.worker.mjs')),
  ]);
  const html = `<!doctype html>
<html lang="en" data-rendered="false">
<head><meta charset="utf-8"><style>
  body{margin:0;padding:16px;background:#dfe4ec}
  #pdf-pages{display:flex;flex-direction:column;align-items:center;gap:14px}
  canvas{display:block;max-width:100%;height:auto;background:#fff;box-shadow:0 2px 10px #17203340}
</style></head>
<body><main id="pdf-pages"></main>
<script type="module">
  import * as pdfjsLib from '/pdfjs/pdf.mjs';
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.mjs';
  try {
    const pdfDocument = await pdfjsLib.getDocument({ url: '/mapping.pdf', useSystemFonts: true }).promise;
    const container = window.document.getElementById('pdf-pages');
    for (let number = 1; number <= pdfDocument.numPages; number += 1) {
      const pdfPage = await pdfDocument.getPage(number);
      const viewport = pdfPage.getViewport({ scale: 1.25 });
      const canvas = window.document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('Could not create a PDF rendering canvas.');
      await pdfPage.render({ canvasContext: context, viewport }).promise;
      container.append(canvas);
    }
    window.document.documentElement.dataset.rendered = 'true';
  } catch (error) {
    window.document.documentElement.dataset.renderError =
      error instanceof Error ? error.stack ?? error.message : String(error);
  }
</script></body></html>`;
  const context = await browser.newContext({
    viewport: { width: 1280, height: 960 },
    deviceScaleFactor: 1,
  });

  try {
    await context.route('http://pdf-preview.local/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const resource = {
        '/': { contentType: 'text/html', body: html },
        '/mapping.pdf': { contentType: 'application/pdf', body: pdf },
        '/pdfjs/pdf.mjs': { contentType: 'text/javascript', body: pdfJs },
        '/pdfjs/pdf.worker.mjs': { contentType: 'text/javascript', body: pdfWorker },
      }[pathname];

      if (!resource) {
        await route.fulfill({ status: 404, body: 'Not found' });
        return;
      }

      await route.fulfill({
        status: 200,
        contentType: resource.contentType,
        body: resource.body,
      });
    });

    const page = await context.newPage();
    await page.goto('http://pdf-preview.local/');
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.rendered === 'true' ||
        Boolean(document.documentElement.dataset.renderError),
      null,
      { timeout: 30_000 },
    );
    const renderError = await page.locator('html').getAttribute('data-render-error');
    if (renderError) {
      throw new Error(`Could not render PDF "${pdfPath}": ${renderError}`);
    }

    await testInfo.attach(attachmentName, {
      body: await page.locator('#pdf-pages').screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
  } finally {
    await context.close();
  }
}

export function validateExcelMappings(dataPackName: string): void {
  const { fields, rules } = getValidationData(dataPackName);
  const fieldIds = new Set(fields.map((field) => field.id));
  const ruleIds = new Set(rules.map((rule) => rule.id));

  expect(fieldIds.size).toBe(fields.length);
  expect(ruleIds.size).toBe(rules.length);

  for (const rule of rules) {
    expect(rule.fieldIds.length, `${rule.id} must map to a field`).toBeGreaterThan(0);
    for (const fieldId of rule.fieldIds) {
      expect(fieldIds, `${rule.id} references ${fieldId}`).toContain(fieldId);
      expect(
        fields.find((field) => field.id === fieldId)!.ruleIds,
        `${fieldId} must list ${rule.id}`,
      ).toContain(rule.id);
    }
  }

  for (const field of fields) {
    for (const ruleId of field.ruleIds) {
      expect(ruleIds, `${field.id} references ${ruleId}`).toContain(ruleId);
      expect(
        rules.find((rule) => rule.id === ruleId)!.fieldIds,
        `${ruleId} must list ${field.id}`,
      ).toContain(field.id);
    }
  }
}

export async function validateFieldsAndRules(dataPackName: string): Promise<void> {
  const { fields, rules, xml, testCases, testCasePdfs } =
    getValidationData(dataPackName);

  for (const field of fields) {
    await test.step(
      `${field.id} ${field.name} (${field.xpath}): XML and claim-letter PDF value`,
      async () => {
        try {
          expect.soft(field.id, 'Field ID in Data_Fields.xlsx').not.toBe('');
          expect.soft(field.name, `${field.id} field name in Data_Fields.xlsx`).not.toBe('');
          expect.soft(field.xpath, `${field.id} XPath in Data_Fields.xlsx`).not.toBe('');

          const xmlValue = readXmlField(xml, field);
          expect
            .soft(xmlValue, `${field.id} XML value at ${field.xpath}`)
            .toBe(field.xmlValue);

          if (field.printedAs !== '-') {
            const positions = getTestCasePdfPositions(
              testCases.filter((testCase) => testCase.fieldIds.includes(field.id)),
            );
            for (const pdf of testCasePdfs) {
              const pdfTexts = positions.length
                ? positions.map((position) => ({
                    text: getScopedPdfText(pdf.pages, position),
                    location: ` in ${position.description}`,
                  }))
                : [{ text: pdf.text, location: '' }];
              for (const scopedPdf of pdfTexts) {
                expect
                  .soft(
                    scopedPdf.text,
                    `${field.id} printed value in ${pdf.label}${scopedPdf.location} "${field.printedAs}"`,
                  )
                  .toContain(field.printedAs);
              }
            }
          }
        } catch (error) {
          expect
            .soft(error instanceof Error ? error.message : String(error))
            .toBe('');
        }
      },
    );
  }

  for (const rule of rules) {
    await test.step(`${rule.id} ${rule.name}: XPath and PDF outcome`, async () => {
      try {
        softRuleCheck(rule, dataPackName);
      } catch (error) {
        expect
          .soft(error instanceof Error ? error.message : String(error))
          .toBe('');
      }
    });
  }
}

export async function validatePdfComparison(
  testInfo: TestInfo,
  dataPackName: string,
): Promise<void> {
  const data = getValidationData(dataPackName);
  const candidatePages = await extractPdfPages(data.candidatePdfPath);
  const report: PdfComparisonReport = comparePdfPages(
    data.scripturaPdfPath,
    data.candidatePdfPath,
    data.pdfPages,
    candidatePages,
  );

  await testInfo.attach('pdf-comparison.json', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
  const executablePath = process.env.CHROME_EXECUTABLE_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    await attachPdfScreenshot(
      browser,
      data.scripturaPdfPath,
      'scriptura-pdf-screenshot.png',
      testInfo,
    );
    await attachPdfScreenshot(
      browser,
      data.candidatePdfPath,
      'candidate-pdf-screenshot.png',
      testInfo,
    );
  } finally {
    await browser.close();
  }

  expect(report.basePageCount).toBeGreaterThan(0);
  expect(report.candidatePageCount).toBeGreaterThan(0);

  if (report.status === 'DIFFERENCES_FOUND') {
    console.warn(
      `PDF differences found; review the attached pdf-comparison.json and raise a defect if appropriate. ${report.differences.length} page(s) differ.`,
    );
  } else {
    console.log('The Scriptura and candidate PDFs have matching extracted text and page sizes.');
  }
}
