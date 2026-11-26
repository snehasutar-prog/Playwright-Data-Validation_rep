import { test } from '@playwright/test';
import {
  initializeDataPackValidation,
  selectedDataPackName,
  validateExcelMappings,
  validateFieldsAndRules,
  validatePdfComparison,
} from '../utils/claimLetterValidation';

test.describe(`${selectedDataPackName} claims letter validation`, () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await initializeDataPackValidation();
  });

  test(
    'Validates Excel mappings, mapped business rules, and claim-letter PDFs',
    async ({}, testInfo) => {
      await test.step('Validate Excel field and rule mappings', () => {
        validateExcelMappings();
      });

      await test.step('Validate mapped business rules and expected Scriptura PDF text', async () => {
        await validateFieldsAndRules();
      });

      await test.step('Attach Scriptura/Elab PDF comparison evidence', async () => {
        await validatePdfComparison(testInfo);
      });
    },
  );
});
