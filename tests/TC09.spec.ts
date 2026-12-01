import { test } from '@playwright/test';
import {
  getClaimLetterTestCase,
  initializeDataPackValidation,
  selectedDataPackNames,
  validateClaimLetterTestCase,
} from '../utils/claimLetterValidation';
import { testCaseCountLimit } from './claim-letter-test-suite';

if (testCaseCountLimit === 'all' || testCaseCountLimit >= 9) {
  for (const dataPackName of selectedDataPackNames) {
    test.describe(`${dataPackName} - TC09`, () => {
      test.beforeAll(async () => {
        await initializeDataPackValidation(dataPackName);
      });

      test('Validates testcase TC09 from Test_Cases.xlsx', async ({}, testInfo) => {
        const testCase = getClaimLetterTestCase(dataPackName, 'TC09');
        await validateClaimLetterTestCase(testCase, testInfo, dataPackName);
      });
    });
  }
}
