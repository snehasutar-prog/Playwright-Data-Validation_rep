import { chromium, expect, test, type TestInfo } from '@playwright/test';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  extractExcelSchema,
  type BusinessRule,
  type DataField,
} from './excelSchema';
import {
  comparePdfPages,
  extractPdfPages,
  type PdfComparisonReport,
  type PdfPageText,
} from './pdfComparison';
import {
  evaluateBusinessRule,
  loadXml,
  readXmlField,
} from './xmlValidation';

const projectRoot = resolve(__dirname, '..');
export const selectedDataPackName = process.env.CLAIM_DATA_PACK ?? 'Field1';
const dataPacksRoot = resolve(projectRoot, 'data_pack');
const paths = {
  scripturaPdf: resolve(
    projectRoot,
    process.env.SCRIPTURA_PDF ??
      `Test Output/Scriptura Outputs/Sc_${selectedDataPackName} claim letter pdf/Claim_Settlement_Letter_Scriptura.pdf`,
  ),
  candidatePdf: resolve(
    projectRoot,
    process.env.ELAB_PDF ??
      `Test Output/Smart IQ Outputs/Sm_${selectedDataPackName}_output_pdf/Claim_Settlement_Letter_ANNOTATED_smartIQ.pdf`,
  ),
};

interface ValidationData {
  fields: DataField[];
  rules: BusinessRule[];
  xml: Awaited<ReturnType<typeof loadXml>>;
  pdfPages: PdfPageText[];
  pdfText: string;
}

const ruleEvidence: Record<string, RegExp> = {
  R03: /Vehicle details/i,
  R04: /full liability|accepted in full|100%[^.]*liabilit/i,
  R05: /We have accepted\s+\d+%\s+of the liability/i,
  R06: /Less policy excess/i,
  R07: /by bank transfer/i,
  R08: /by cheque/i,
  R09: /senior claims approval/i,
  R10: /injury support/i,
  R11: /Recovering costs from the other party/i,
  R12: /Free interpreter services are available/i,
  R13: /sorry this has taken longer than our usual/i,
};

let validationData: ValidationData | undefined;

function getValidationData(): ValidationData {
  if (!validationData) {
    throw new Error('Validation data was not initialized.');
  }
  return validationData;
}

async function getDataPackPaths(): Promise<{
  fields: string;
  rules: string;
  xml: string;
}> {
  const packEntries = await readdir(dataPacksRoot, { withFileTypes: true });
  const availablePacks = packEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  if (!availablePacks.includes(selectedDataPackName)) {
    throw new Error(
      `Data pack "${selectedDataPackName}" was not found in ${dataPacksRoot}. Available packs: ${availablePacks.join(', ')}.`,
    );
  }

  const packRoot = resolve(dataPacksRoot, selectedDataPackName);
  const packEntriesInDirectory = await readdir(packRoot, { withFileTypes: true });
  const xmlDirectories = packEntriesInDirectory.filter(
    (entry) => entry.isDirectory() && entry.name.toLowerCase().endsWith('_xml'),
  );
  if (xmlDirectories.length !== 1) {
    throw new Error(
      `Expected one *_xml directory in data pack "${selectedDataPackName}", found ${xmlDirectories.length}.`,
    );
  }

  return {
    fields: resolve(packRoot, 'Data_Fields.xlsx'),
    rules: resolve(packRoot, 'Business_Rules.xlsx'),
    xml: resolve(packRoot, xmlDirectories[0].name, 'Claim_Letter_Data.xml'),
  };
}

function softRuleCheck(rule: BusinessRule, field: DataField): void {
  const data = getValidationData();
  expect.soft(rule.fieldIds, `${rule.id} mapping`).toContain(field.id);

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

  if (rule.id === 'R01') {
    const brandField = data.fields.find((item) => item.id === 'F03');
    if (!brandField) throw new Error('Field F03 (Brand) is missing.');
    const brand = readXmlField(data.xml, brandField);
    const expectedBrand = actualResult ? brand : 'HomeSure';
    expect
      .soft(data.pdfText, `${rule.id} expected letterhead in Scriptura PDF`)
      .toContain(`${expectedBrand} Insurance`);
    return;
  }

  if (rule.id === 'R02') {
    const title = data.fields.find((item) => item.id === 'F04');
    const firstName = data.fields.find((item) => item.id === 'F05');
    const lastName = data.fields.find((item) => item.id === 'F06');
    if (!title || !firstName || !lastName) {
      throw new Error('R02 references missing salutation fields.');
    }

    const salutationName = actualResult
      ? `${readXmlField(data.xml, title)} ${readXmlField(data.xml, lastName)}`
      : `${readXmlField(data.xml, firstName)} ${readXmlField(data.xml, lastName)}`;
    expect
      .soft(data.pdfText, `${rule.id} expected salutation in Scriptura PDF`)
      .toContain(`Dear ${salutationName},`);
    return;
  }

  const evidence = ruleEvidence[rule.id];
  if (!evidence) {
    throw new Error(`No PDF evidence check is defined for business rule ${rule.id}.`);
  }
  if (actualResult) {
    expect
      .soft(data.pdfText, `${rule.id} expected content in Scriptura PDF`)
      .toMatch(evidence);
  } else {
    expect
      .soft(data.pdfText, `${rule.id} content should be hidden in Scriptura PDF`)
      .not.toMatch(evidence);
  }
}

export async function initializeDataPackValidation(): Promise<void> {
  const dataPackPaths = await getDataPackPaths();
  const [{ fields, rules }, xml, pdfPages] = await Promise.all([
    extractExcelSchema(dataPackPaths.fields, dataPackPaths.rules),
    loadXml(dataPackPaths.xml),
    extractPdfPages(paths.scripturaPdf),
  ]);

  validationData = {
    fields,
    rules,
    xml,
    pdfPages,
    pdfText: pdfPages.map((page) => page.text).join(' '),
  };
}

export function validateExcelMappings(): void {
  const { fields, rules } = getValidationData();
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

export async function validateFieldsAndRules(): Promise<void> {
  const { fields, rules, xml, pdfText } = getValidationData();
  const rulesById = new Map(rules.map((rule) => [rule.id, rule]));

  for (const field of fields) {
    await test.step(`${field.id} ${field.name}: XML and PDF value`, async () => {
      try {
        const xmlValue = readXmlField(xml, field);
        expect
          .soft(xmlValue, `${field.id} XML value at ${field.xpath}`)
          .toBe(field.xmlValue);

        if (field.printedAs !== '-') {
          expect
            .soft(
              pdfText,
              `${field.id} printed value in Scriptura PDF "${field.printedAs}"`,
            )
            .toContain(field.printedAs);
        }
      } catch (error) {
        expect
          .soft(error instanceof Error ? error.message : String(error))
          .toBe('');
      }
    });

    for (const ruleId of field.ruleIds) {
      await test.step(`${field.id} applies ${ruleId}`, async () => {
        try {
          const rule = rulesById.get(ruleId);
          if (!rule) throw new Error(`${field.id} references missing rule ${ruleId}.`);
          softRuleCheck(rule, field);
        } catch (error) {
          expect
            .soft(error instanceof Error ? error.message : String(error))
            .toBe('');
        }
      });
    }
  }
}

export async function validatePdfComparison(testInfo: TestInfo): Promise<void> {
  const candidatePages = await extractPdfPages(paths.candidatePdf);
  const data = getValidationData();
  const report: PdfComparisonReport = comparePdfPages(
    paths.scripturaPdf,
    paths.candidatePdf,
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
    const page = await browser.newPage({
      viewport: { width: 1280, height: 960 },
      deviceScaleFactor: 1,
    });
    for (const [name, path] of [
      ['scriptura', paths.scripturaPdf],
      ['candidate', paths.candidatePdf],
    ]) {
      await page.goto(pathToFileURL(path).href, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1000);
      await testInfo.attach(`${name}-pdf-screenshot.png`, {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });
    }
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
