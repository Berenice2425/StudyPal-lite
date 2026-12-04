import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export interface SemanticChunk {
  pageNumber: number;
  text: string;
}

export async function extractPdfPages(
  file: File,
  onProgress?: (current: number, total: number) => void
): Promise<ExtractedPage[]> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;
  const pages: ExtractedPage[] = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const textContent = await page.getTextContent();
    const strings = textContent.items
      .map((item) => ('str' in item ? item.str : ''))
      .filter(Boolean);
    const normalized = strings.join(' ').replace(/\s+/g, ' ').trim();
    if (normalized.length > 0) {
      pages.push({ pageNumber: pageNum, text: normalized });
    }
    onProgress?.(pageNum, pdf.numPages);
  }

  return pages;
}

/**
 * Context-Preserving Semantic Chunking (Section 4A):
 * Groups page text along slide boundaries into ~1,200-1,500 token (~5,000 char) chunks
 * with a ~150-token (~600 char) overlap so cross-slide definitions remain intact.
 */
export function chunkExtractedPages(pages: ExtractedPage[]): SemanticChunk[] {
  const MAX_CHUNK_CHARS = 5200;
  const OVERLAP_CHARS = 600;
  const chunks: SemanticChunk[] = [];

  let buffer = '';
  let anchorPage = pages[0]?.pageNumber ?? 1;

  for (const page of pages) {
    const pageBlock = `[Page ${page.pageNumber}] ${page.text}`;
    if (buffer.length + pageBlock.length > MAX_CHUNK_CHARS && buffer.length > 0) {
      chunks.push({ pageNumber: anchorPage, text: buffer.trim() });
      const tailOverlap = buffer.slice(Math.max(0, buffer.length - OVERLAP_CHARS));
      buffer = `${tailOverlap}\n\n${pageBlock}`;
      anchorPage = page.pageNumber;
    } else {
      if (!buffer) anchorPage = page.pageNumber;
      buffer = buffer ? `${buffer}\n\n${pageBlock}` : pageBlock;
    }
  }

  if (buffer.trim().length > 0) {
    chunks.push({ pageNumber: anchorPage, text: buffer.trim() });
  }

  return chunks;
}

export function chunkPlainText(rawText: string): SemanticChunk[] {
  let paragraphs = rawText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 1 && rawText.length > 1800) {
    paragraphs = rawText
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
  }

  if (paragraphs.length === 0) return [];

  const pages: ExtractedPage[] = [];
  let pageIdx = 1;
  let acc = '';

  for (const para of paragraphs) {
    if (acc.length + para.length > 2000 && acc.length > 0) {
      pages.push({ pageNumber: pageIdx++, text: acc });
      acc = para;
    } else {
      acc = acc ? `${acc}\n${para}` : para;
    }
  }
  if (acc) pages.push({ pageNumber: pageIdx, text: acc });

  return chunkExtractedPages(pages);
}
