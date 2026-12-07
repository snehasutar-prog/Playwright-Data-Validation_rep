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

if (testCaseCountLimit === 'all' || testCaseCountLimit >= 8) {
  for (const dataPackName of selectedDataPackNames) {
    test.describe(`${dataPackName} - TC08`, () => {
      test.beforeAll(async () => {
        await initializeDataPackValidation(dataPackName);
      });

      test('Validates fields, rules, and testcase TC08 from Test_Cases.xlsx', async ({}, testInfo) => {
        const testCase = getClaimLetterTestCase(dataPackName, 'TC08');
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
