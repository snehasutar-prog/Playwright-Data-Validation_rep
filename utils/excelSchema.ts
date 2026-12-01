import ExcelJS from 'exceljs';

export interface DataField {
  id: string;
  name: string;
  xpath: string;
  xmlValue: string;
  printedAs: string;
  ruleIds: string[];
}

export interface BusinessRule {
  id: string;
  name: string;
  condition: string;
  fieldIds: string[];
  whenTrue: string;
  whenFalse: string;
  resultWithDummyXml: string;
  pdfState: string;
}

export interface ClaimLetterTestCase {
  id: string;
  templateId: string;
  templateName: string;
  ruleId: string;
  ruleName: string;
  fieldIds: string[];
  fieldNames: string[];
  product: string;
  testData: string;
  expectedResult: string;
}

function cellText(cell: ExcelJS.Cell): string {
  return String(cell.text ?? '').trim();
}

function readTable(
  worksheet: ExcelJS.Worksheet,
  requiredHeaders: string[],
): Array<Record<string, string>> {
  let headerRowNumber = 0;
  let columns = new Map<string, number>();

  worksheet.eachRow((row, rowNumber) => {
    if (headerRowNumber) return;

    const candidateColumns = new Map<string, number>();
    row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      candidateColumns.set(cellText(cell), columnNumber);
    });

    if (requiredHeaders.every((header) => candidateColumns.has(header))) {
      headerRowNumber = rowNumber;
      columns = candidateColumns;
    }
  });

  if (!headerRowNumber) {
    throw new Error(
      `Could not find required headers (${requiredHeaders.join(', ')}) in worksheet "${worksheet.name}".`,
    );
  }

  const records: Array<Record<string, string>> = [];
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRowNumber) return;

    const record = Object.fromEntries(
      requiredHeaders.map((header) => [
        header,
        cellText(row.getCell(columns.get(header)!)),
      ]),
    );

    if (Object.values(record).some(Boolean)) records.push(record);
  });

  return records;
}

function parseFieldIds(value: string): string[] {
  const ids = new Set<string>();
  const rangePattern = /F(\d+)(?:\s*-\s*F?(\d+))?/g;

  for (const match of value.matchAll(rangePattern)) {
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;

    if (end < start) {
      throw new Error(`Invalid field range "${match[0]}" in Business_Rules.xlsx.`);
    }

    for (let number = start; number <= end; number += 1) {
      ids.add(`F${String(number).padStart(2, '0')}`);
    }
  }

  return [...ids];
}

function parseRuleIds(value: string): string[] {
  return [...new Set(value.match(/R\d{2}/g) ?? [])];
}

async function loadWorkbook(path: string): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path);
  return workbook;
}

export async function extractExcelSchema(
  fieldsPath: string,
  rulesPath: string,
): Promise<{ fields: DataField[]; rules: BusinessRule[] }> {
  const [fieldsWorkbook, rulesWorkbook] = await Promise.all([
    loadWorkbook(fieldsPath),
    loadWorkbook(rulesPath),
  ]);
  const fieldsSheet = fieldsWorkbook.worksheets[0];
  const rulesSheet = rulesWorkbook.worksheets[0];

  if (!fieldsSheet || !rulesSheet) {
    throw new Error('Both Excel workbooks must contain at least one worksheet.');
  }

  const fields = readTable(fieldsSheet, [
    'Field ID',
    'Field name',
    'XPath',
    'Value in dummy XML',
    'Printed as',
    'Used by rules',
  ]).map((row): DataField => ({
    id: row['Field ID'],
    name: row['Field name'],
    xpath: row.XPath,
    xmlValue: row['Value in dummy XML'],
    printedAs: row['Printed as'],
    ruleIds: parseRuleIds(row['Used by rules']),
  }));

  const rules = readTable(rulesSheet, [
    'Rule ID',
    'Rule name',
    'Condition (XPath 1.0)',
    'Data fields',
    'When TRUE',
    'When FALSE',
    'Result with dummy XML',
    'In the PDF',
  ]).map((row): BusinessRule => ({
    id: row['Rule ID'],
    name: row['Rule name'],
    condition: row['Condition (XPath 1.0)'],
    fieldIds: parseFieldIds(row['Data fields']),
    whenTrue: row['When TRUE'],
    whenFalse: row['When FALSE'],
    resultWithDummyXml: row['Result with dummy XML'].toUpperCase(),
    pdfState: row['In the PDF'],
  }));

  if (fields.length === 0 || rules.length === 0) {
    throw new Error('The Excel workbooks must contain fields and business rules.');
  }

  return { fields, rules };
}

export async function extractClaimLetterTestCases(
  testCasesPath: string,
): Promise<ClaimLetterTestCase[]> {
  const workbook = await loadWorkbook(testCasesPath);
  const worksheet = workbook.worksheets.find(
    (sheet) => sheet.name.toLowerCase().replace(/\s+/g, '') === 'testcases',
  );

  if (!worksheet) {
    throw new Error(
      `Could not find the Test Cases worksheet in ${testCasesPath}.`,
    );
  }

  const rows = readTable(worksheet, [
    'TC#',
    'Template Id',
    'Template Name',
    'Business Rule',
    'Business Rule Name',
    'Field ID',
    'Field Name',
    'Product',
    'Test Data',
    'Expected result',
  ]);

  return rows.map((row) => ({
    id: row['TC#'],
    templateId: row['Template Id'],
    templateName: row['Template Name'],
    ruleId: row['Business Rule'],
    ruleName: row['Business Rule Name'],
    fieldIds: row['Field ID'].match(/F\d{2}/g) ?? [],
    fieldNames: row['Field Name']
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean),
    product: row.Product,
    testData: row['Test Data'],
    expectedResult: row['Expected result'],
  }));
}
