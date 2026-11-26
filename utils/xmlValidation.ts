import { readFile } from 'node:fs/promises';
import { DOMParser, type Document } from '@xmldom/xmldom';
import * as xpath from 'xpath';
import type { BusinessRule, DataField } from './excelSchema';

function xpathContext(document: Document): Node {
  return document as unknown as Node;
}

export async function loadXml(path: string): Promise<Document> {
  const xml = await readFile(path, 'utf8');
  const errors: string[] = [];
  const document = new DOMParser({
    onError: (_level, message) => errors.push(message),
  }).parseFromString(xml, 'application/xml');

  if (errors.length > 0) {
    throw new Error(`Could not parse XML at ${path}: ${errors.join('; ')}`);
  }

  return document;
}

export function readXmlField(document: Document, field: DataField): string {
  const matches = xpath.select(field.xpath, xpathContext(document));

  if (!xpath.isArrayOfNodes(matches) || matches.length !== 1) {
    throw new Error(
      `Expected one XML value for ${field.id} (${field.xpath}), found ${xpath.isArrayOfNodes(matches) ? matches.length : 'a scalar result'}.`,
    );
  }

  const node = matches[0];
  return (xpath.isAttribute(node) ? node.nodeValue ?? '' : node.textContent ?? '').trim();
}

export function evaluateBusinessRule(
  document: Document,
  rule: BusinessRule,
): boolean {
  const result = xpath.select(rule.condition, xpathContext(document));

  if (typeof result !== 'boolean') {
    throw new Error(
      `Business rule ${rule.id} did not evaluate to a boolean: ${rule.condition}`,
    );
  }

  return result;
}
