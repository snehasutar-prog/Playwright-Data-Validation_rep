import { test } from '@playwright/test';
import {
  getClaimLetterTestCase,
  initializeDataPackValidation,
  selectedDataPackNames,
  validateClaimLetterTestCase,
} from '../utils/claimLetterValidation';
import { testCaseCountLimit } from './claim-letter-test-suite';

if (testCaseCountLimit === 'all' || testCaseCountLimit >= 4) {
  for (const dataPackName of selectedDataPackNames) {
    test.describe(`${dataPackName} - TC04`, () => {
      test.beforeAll(async () => {
        await initializeDataPackValidation(dataPackName);
      });

      test('Validates testcase TC04 from Test_Cases.xlsx', async ({}, testInfo) => {
        const testCase = getClaimLetterTestCase(dataPackName, 'TC04');
        await validateClaimLetterTestCase(testCase, testInfo, dataPackName);
      });
    });
  }
}
