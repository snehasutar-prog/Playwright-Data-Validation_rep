import { test } from '@playwright/test';
import {
  getClaimLetterTestCase,
  initializeDataPackValidation,
  selectedDataPackNames,
  validateExcelMappings,
  validateFieldsAndRules,
  validateClaimLetterTestCase,
} from '../utils/claimLetterValidation';
import { testCaseCountLimit } from './claim-letter-test-suite';

if (testCaseCountLimit === 'all' || testCaseCountLimit >= 6) {
  for (const dataPackName of selectedDataPackNames) {
    test.describe(`${dataPackName} - TC06`, () => {
      test.beforeAll(async () => {
        await initializeDataPackValidation(dataPackName);
      });

      test('Validates fields, rules, and testcase TC06 from Test_Cases.xlsx', async ({}, testInfo) => {
        const testCase = getClaimLetterTestCase(dataPackName, 'TC06');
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
