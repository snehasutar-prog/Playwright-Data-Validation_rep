import { expect, test } from '@playwright/test';
import * as xpath from 'xpath';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  extractClaimLetterTestCases,
  extractExcelSchema,
  type BusinessRule,
} from '../utils/excelSchema';
import {
  initializeDataPackValidation,
  selectedDataPackNames,
  validateExcelMappings,
  validateFieldsAndRules,
  validateClaimLetterTestCase,
  validatePdfComparison,
} from '../utils/claimLetterValidation';
import { loadRuleBranchScenarios } from '../utils/ruleBranchScenarios';
import { evaluateBusinessRule, loadXml } from '../utils/xmlValidation';

function setXmlValue(document: Awaited<ReturnType<typeof loadXml>>, xpathExpression: string, value: string): void {
  const matches = xpath.select(xpathExpression, document as unknown as Node);
  expect(xpath.isArrayOfNodes(matches), `XML XPath ${xpathExpression} must return nodes`).toBe(true);
  if (!xpath.isArrayOfNodes(matches) || matches.length !== 1) {
    throw new Error(`Expected one XML node for ${xpathExpression}, found ${xpath.isArrayOfNodes(matches) ? matches.length : 'a scalar'}.`);
  }

  const node = matches[0];
  if (xpath.isAttribute(node)) {
    const owner = node.ownerElement;
    if (!owner) {
      throw new Error(`XML attribute ${xpathExpression} has no owner element.`);
    }
    owner.setAttribute(node.name, value);
  } else {
    node.textContent = value;
  }
}

for (const dataPackName of selectedDataPackNames) {
  test.describe(`${dataPackName} - Full functional coverage`, () => {
    test.beforeAll(async () => {
      await initializeDataPackValidation(dataPackName);
    });

    test('Validates workbook mappings, all fields, all baseline rules, and PDFs', async ({}, testInfo) => {
      validateExcelMappings(dataPackName);
      await validateFieldsAndRules(dataPackName);
      await validatePdfComparison(testInfo, dataPackName);
    });

    test('Covers positive and negative XPath branches for R01-R13', async () => {
      const projectRoot = resolve(__dirname, '..');
      const packRoot = resolve(projectRoot, 'data_pack', dataPackName);
      const xmlDirectory = readdirSync(packRoot, { withFileTypes: true })
        .find((entry) => entry.isDirectory() && entry.name.toLowerCase().endsWith('_xml'));
      expect(xmlDirectory, `${dataPackName} must contain one *_xml directory`).toBeDefined();
      if (!xmlDirectory) return;

      const xmlPath = resolve(packRoot, xmlDirectory.name, 'Claim_Letter_Data.xml');
      const fieldsPath = resolve(packRoot, 'Data_Fields.xlsx');
      const rulesPath = resolve(packRoot, 'Business_Rules.xlsx');
      const { rules } = await extractExcelSchema(fieldsPath, rulesPath);
      const ruleBranchScenarios = await loadRuleBranchScenarios();

      for (const scenario of ruleBranchScenarios) {
        await test.step(`${scenario.ruleId} true and false branches`, async () => {
          const rule = rules.find((item: BusinessRule) => item.id === scenario.ruleId);
          expect(rule, `${scenario.ruleId} must exist in Business_Rules.xlsx`).toBeDefined();
          if (!rule) return;

          const trueDocument = await loadXml(xmlPath);
          setXmlValue(trueDocument, scenario.xpath, scenario.trueValue);
          expect(evaluateBusinessRule(trueDocument, rule), `${scenario.ruleId} true branch`).toBe(true);

          const falseDocument = await loadXml(xmlPath);
          setXmlValue(falseDocument, scenario.xpath, scenario.falseValue);
          expect(evaluateBusinessRule(falseDocument, rule), `${scenario.ruleId} false branch`).toBe(false);
        });
      }
    });

    test('Validates every executable workbook test-case row', async ({}, testInfo) => {
      const testCasesPath = resolve(__dirname, '..', 'test_data', 'Test_Cases.xlsx');
      const testCases = await extractClaimLetterTestCases(testCasesPath);
      const projectRoot = resolve(__dirname, '..');
      const packRoot = resolve(projectRoot, 'data_pack', dataPackName);
      const { fields, rules } = await extractExcelSchema(
        resolve(packRoot, 'Data_Fields.xlsx'),
        resolve(packRoot, 'Business_Rules.xlsx'),
      );

      const ids = testCases.map((testCase) => testCase.id);
      expect(new Set(ids).size, 'Test Case IDs must be unique').toBe(ids.length);

      for (const testCase of testCases) {
        await test.step(`${testCase.id} ${testCase.templateId}`, async () => {
          expect(testCase.ruleId, `${testCase.id} rule ID`).not.toBe('');
          expect(testCase.fieldIds.length, `${testCase.id} field IDs`).toBeGreaterThan(0);

          const rule = rules.find((item) => item.id === testCase.ruleId);
          expect(rule, `${testCase.id} rule must exist`).toBeDefined();
          for (const fieldId of testCase.fieldIds) {
            expect(fields.some((field) => field.id === fieldId), `${testCase.id} ${fieldId} must exist`).toBe(true);
          }

          const outcome = testCase.expectedResult.match(/business rule is\s+(true|false)\b/i);
          if (!outcome) {
            throw new Error(`${testCase.id} does not define an explicit true/false business-rule outcome.`);
          }

          await validateClaimLetterTestCase(testCase, testInfo, dataPackName);
        });
      }
    });
  });
}
