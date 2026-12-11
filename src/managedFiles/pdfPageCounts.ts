/**
 * Page counts of the PDFs core opened for Claude, by absolute path. The
 * credential guard reads it to refuse whole-file reads of long PDFs; a path
 * missing here has an unknown count.
 */

/** The most pages a PDF may have to be read whole; longer ones are read in page ranges. */
export const PDF_WHOLE_READ_MAX_PAGES = 30;

/** The most pages one ranged read of a PDF may cover. */
export const PDF_RANGE_MAX_PAGES = 20;

const counts = new Map<string, number>();

/** Records the page count of the PDF at `path`, replacing any earlier count. */
export function recordPdfPageCount(path: string, pageCount: number): void {
  counts.set(path, pageCount);
}

/** Returns the recorded page count of the PDF at `path`, or undefined when unknown. */
export function pdfPageCountOf(path: string): number | undefined {
  return counts.get(path);
}

/** Forgets every recorded page count; tests only. */
export function clearPdfPageCountsForTesting(): void {
  counts.clear();
}
