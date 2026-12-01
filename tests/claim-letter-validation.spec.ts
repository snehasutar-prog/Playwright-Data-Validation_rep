import { test } from '@playwright/test';
import {
  initializeDataPackValidation,
  selectedDataPackNames,
  validateExcelMappings,
  validateFieldsAndRules,
  validatePdfComparison,
} from '../utils/claimLetterValidation';

for (const dataPackName of selectedDataPackNames) {
  test.describe(`${dataPackName} claims letter validation`, () => {
    test.beforeAll(async () => {
      await initializeDataPackValidation(dataPackName);
    });

    test(
      'Validates Excel mappings, mapped business rules, and claim-letter PDFs',
      async ({}, testInfo) => {
        await test.step('Validate Excel field and rule mappings', () => {
          validateExcelMappings(dataPackName);
        });

        await test.step('Validate mapped business rules and expected Scriptura PDF text', async () => {
          await validateFieldsAndRules(dataPackName);
        });

        await test.step('Attach Scriptura/Elab PDF comparison evidence', async () => {
          await validatePdfComparison(testInfo, dataPackName);
        });
      },
    );
  });
}
