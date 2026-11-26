import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import {
  extractExcelSchema,
  type BusinessRule,
  type DataField,
} from '../utils/excelSchema';
import {
  comparePdfPages,
  extractPdfPages,
  type PdfPageText,
} from '../utils/pdfComparison';
import {
  evaluateBusinessRule,
  loadXml,
  readXmlField,
} from '../utils/xmlValidation';

const projectRoot = resolve(__dirname, '..');
const paths = {
  fields: resolve(projectRoot, 'data_pack', 'Field1', 'Data_Fields.xlsx'),
  rules: resolve(projectRoot, 'data_pack', 'Field1', 'Business_Rules.xlsx'),
  xml: resolve(
    projectRoot,
    'data_pack',
    'Field1',
    'field1_xml',
    'Claim_Letter_Data.xml',
  ),
  scripturaPdf: resolve(
    projectRoot,
    process.env.SCRIPTURA_PDF ??
      'Test Output/Scriptura Outputs/Sc_Field1 claim letter pdf/Claim_Settlement_Letter_Scriptura.pdf',
  ),
  candidatePdf: resolve(
    projectRoot,
    process.env.ELAB_PDF ??
      'Test Output/Smart IQ Outputs/Sm_Field1_output_pdf/Claim_Settlement_Letter_ANNOTATED_smartIQ.pdf',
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
      .soft(data.pdfText, `${rule.id} expected letterhead`)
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
      .soft(data.pdfText, `${rule.id} expected salutation`)
      .toContain(`Dear ${salutationName},`);
    return;
  }

  const evidence = ruleEvidence[rule.id];
  if (!evidence) {
    throw new Error(`No PDF evidence check is defined for business rule ${rule.id}.`);
  }
  if (actualResult) {
    expect.soft(data.pdfText, `${rule.id} expected PDF content`).toMatch(evidence);
  } else {
    expect
      .soft(data.pdfText, `${rule.id} content should be hidden`)
      .not.toMatch(evidence);
  }
}

test.describe('Field1 claims letter validation', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    const [{ fields, rules }, xml, pdfPages] = await Promise.all([
      extractExcelSchema(paths.fields, paths.rules),
      loadXml(paths.xml),
      extractPdfPages(paths.scripturaPdf),
    ]);

    validationData = {
      fields,
      rules,
      xml,
      pdfPages,
      pdfText: pdfPages.map((page) => page.text).join(' '),
    };
  });

  test('Excel field and rule mappings are reciprocal', () => {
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
  });

  test('Validates fields and their mapped business rules', async () => {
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
              .soft(pdfText, `${field.id} printed value "${field.printedAs}"`)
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
  });

  test('Compares the Scriptura PDF with the Elab candidate PDF', async ({}, testInfo) => {
    const candidatePages = await extractPdfPages(paths.candidatePdf);
    const data = getValidationData();
    const report = comparePdfPages(
      paths.scripturaPdf,
      paths.candidatePdf,
      data.pdfPages,
      candidatePages,
    );

    await testInfo.attach('pdf-comparison.json', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json',
    });
    expect(report.basePageCount).toBeGreaterThan(0);
    expect(report.candidatePageCount).toBeGreaterThan(0);

    if (report.status === 'DIFFERENCES_FOUND') {
      console.warn(
        `PDF differences found; review the attached pdf-comparison.json and raise a defect if appropriate. ${report.differences.length} page(s) differ.`,
      );
    } else {
      console.log('The Scriptura and candidate PDFs have matching extracted text and page sizes.');
    }
  });
});
