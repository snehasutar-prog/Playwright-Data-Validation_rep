import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface RuleBranchScenario {
  ruleId: string;
  xpath: string;
  trueValue: string;
  falseValue: string;
}

function isRuleBranchScenario(value: unknown): value is RuleBranchScenario {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const scenario = value as Record<string, unknown>;
  return (
    typeof scenario.ruleId === 'string' &&
    typeof scenario.xpath === 'string' &&
    typeof scenario.trueValue === 'string' &&
    typeof scenario.falseValue === 'string'
  );
}

export async function loadRuleBranchScenarios(): Promise<RuleBranchScenario[]> {
  const configPath = resolve(__dirname, '..', 'config', 'rule-branch-scenarios.json');
  let value: unknown;

  try {
    value = JSON.parse(await readFile(configPath, 'utf8')) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not load rule branch scenarios from "${configPath}": ${detail}`);
  }

  if (!Array.isArray(value) || !value.every(isRuleBranchScenario)) {
    throw new Error('Rule branch scenarios must be an array of valid scenario objects.');
  }

  const ruleIds = value.map((scenario) => scenario.ruleId);
  if (new Set(ruleIds).size !== ruleIds.length) {
    throw new Error('Rule branch scenarios contain duplicate rule IDs.');
  }

  return value;
}
