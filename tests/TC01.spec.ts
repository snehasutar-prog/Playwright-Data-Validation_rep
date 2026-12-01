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

      test('Validates testcase TC01 from Test_Cases.xlsx', async ({}, testInfo) => {
        const testCase = getClaimLetterTestCase(dataPackName, 'TC01');
        await validateExcelMappings(dataPackName);
        await validateFieldsAndRules(dataPackName);
        await validateClaimLetterTestCase(testCase, testInfo, dataPackName);
      });
    });
  }
}
