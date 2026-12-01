import { test } from '@playwright/test';
import {
  getClaimLetterTestCase,
  initializeDataPackValidation,
  selectedDataPackNames,
  validateClaimLetterTestCase,
} from '../utils/claimLetterValidation';
import { testCaseCountLimit } from './claim-letter-test-suite';

if (testCaseCountLimit === 'all' || testCaseCountLimit >= 5) {
  for (const dataPackName of selectedDataPackNames) {
    test.describe(`${dataPackName} - TC05`, () => {
      test.beforeAll(async () => {
        await initializeDataPackValidation(dataPackName);
      });

      test('Validates testcase TC05 from Test_Cases.xlsx', async ({}, testInfo) => {
        const testCase = getClaimLetterTestCase(dataPackName, 'TC05');
        await validateClaimLetterTestCase(testCase, testInfo, dataPackName);
      });
    });
  }
}
