import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export interface PdfPageText {
  pageNumber: number;
  text: string;
  width: number;
  height: number;
  textItems: PdfPositionedText[];
}

export interface PdfPositionedText {
  text: string;
  x: number;
  y: number;
}

export interface PdfTextLine {
  text: string;
  y: number;
}

export interface PdfDifference {
  pageNumber: number;
  pageSizeChanged: boolean;
  textChanged: boolean;
  removedWords: string[];
  addedWords: string[];
}

export interface PdfComparisonReport {
  status: 'MATCH' | 'DIFFERENCES_FOUND';
  basePdf: string;
  candidatePdf: string;
  basePageCount: number;
  candidatePageCount: number;
  pageCountChanged: boolean;
  differences: PdfDifference[];
}

export async function extractPdfPages(path: string): Promise<PdfPageText[]> {
  const loadingTask = getDocument({
    data: new Uint8Array(await readFile(path)),
    useSystemFonts: true,
  });
  const document = await loadingTask.promise;

  try {
    const pages: PdfPageText[] = [];

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const textItems = content.items
        .flatMap((item): PdfPositionedText[] => {
          if (!('str' in item) || !item.str) return [];
          return [{
            text: item.str,
            x: item.transform[4],
            y: item.transform[5],
          }];
        });
      const text = textItems
        .map((item) => item.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const [x1, y1, x2, y2] = page.view;

      pages.push({
        pageNumber,
        text,
        width: Math.round(x2 - x1),
        height: Math.round(y2 - y1),
        textItems,
      });
    }

    return pages;
  } finally {
    await loadingTask.destroy();
  }
}

export function getPdfTextLines(page: PdfPageText): PdfTextLine[] {
  const lines: Array<{ y: number; items: PdfPositionedText[] }> = [];
  for (const item of page.textItems) {
    const line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2);
    if (line) {
      line.items.push(item);
    } else {
      lines.push({ y: item.y, items: [item] });
    }
  }

  return lines
    .map((line) => ({
      y: line.y,
      text: line.items
        .sort((left, right) => left.x - right.x)
        .map((item) => item.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    }))
    .filter((line) => line.text.length > 0)
    .sort((left, right) => right.y - left.y);
}

function wordCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();

  for (const word of text.match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g) ?? []) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }

  return counts;
}

function wordDifferences(
  baseText: string,
  candidateText: string,
): { removedWords: string[]; addedWords: string[] } {
  const baseCounts = wordCounts(baseText);
  const candidateCounts = wordCounts(candidateText);
  const removedWords: string[] = [];
  const addedWords: string[] = [];

  for (const [word, count] of baseCounts) {
    for (let index = candidateCounts.get(word) ?? 0; index < count; index += 1) {
      removedWords.push(word);
    }
  }

  for (const [word, count] of candidateCounts) {
    for (let index = baseCounts.get(word) ?? 0; index < count; index += 1) {
      addedWords.push(word);
    }
  }

  return {
    removedWords: removedWords.slice(0, 100),
    addedWords: addedWords.slice(0, 100),
  };
}

export function comparePdfPages(
  basePdf: string,
  candidatePdf: string,
  basePages: PdfPageText[],
  candidatePages: PdfPageText[],
): PdfComparisonReport {
  const differences: PdfDifference[] = [];
  const pageCount = Math.max(basePages.length, candidatePages.length);

  for (let index = 0; index < pageCount; index += 1) {
    const base = basePages[index];
    const candidate = candidatePages[index];
    const pageSizeChanged =
      !base ||
      !candidate ||
      base.width !== candidate.width ||
      base.height !== candidate.height;
    const textChanged = !base || !candidate || base.text !== candidate.text;

    if (pageSizeChanged || textChanged) {
      const words = wordDifferences(base?.text ?? '', candidate?.text ?? '');
      differences.push({
        pageNumber: index + 1,
        pageSizeChanged,
        textChanged,
        ...words,
      });
    }
  }

  return {
    status: differences.length === 0 ? 'MATCH' : 'DIFFERENCES_FOUND',
    basePdf,
    candidatePdf,
    basePageCount: basePages.length,
    candidatePageCount: candidatePages.length,
    pageCountChanged: basePages.length !== candidatePages.length,
    differences,
  };
}
