import { test } from '@playwright/test';
import {
  getClaimLetterTestCase,
  initializeDataPackValidation,
  selectedDataPackNames,
  validateClaimLetterTestCase,
  validateExcelMappings,
  validateFieldsAndRules,
  validatePdfComparison,
} from '../utils/claimLetterValidation';
import { testCaseCountLimit } from './claim-letter-test-suite';

if (testCaseCountLimit === 'all' || testCaseCountLimit >= 1) {
  for (const dataPackName of selectedDataPackNames) {
    test.describe(`${dataPackName} - TC01`, () => {
      test.beforeAll(async () => {
        await initializeDataPackValidation(dataPackName);
      });

      test('Validates TC01 fields, rules, and claim letter PDF data', async ({}, testInfo) => {
        const testCase = getClaimLetterTestCase(dataPackName, 'TC01');
        await test.step(
          'Validate workbook mappings, fields, rules, and claim letter PDF data',
          async () => {
            validateExcelMappings(dataPackName);
            await validateFieldsAndRules(dataPackName);
          },
        );
        await validateClaimLetterTestCase(testCase, testInfo, dataPackName);
      });
    });
  }
}
