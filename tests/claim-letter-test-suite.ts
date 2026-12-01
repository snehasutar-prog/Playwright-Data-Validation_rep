const configuredTestCaseCount = process.env.CLAIM_TEST_CASE_COUNT?.trim().toLowerCase() || 'all';

if (configuredTestCaseCount !== 'all' && !/^[1-9]\d*$/.test(configuredTestCaseCount)) {
  throw new Error('CLAIM_TEST_CASE_COUNT must be "all" or a positive integer.');
}

export const testCaseCountLimit: number | 'all' =
  configuredTestCaseCount === 'all' ? 'all' : Number(configuredTestCaseCount);
