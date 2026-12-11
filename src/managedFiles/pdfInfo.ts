/** Page count of a PDF through poppler's `pdfinfo`; undefined when it can't be read. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";

const execFileAsync = promisify(execFile);

/** Runs `pdfinfo <path>` and returns its stdout. */
export interface PdfInfoDeps {
  run: (path: string) => Promise<string>;
}

/** Production deps: spawns the `pdfinfo` binary with a timeout and output cap. */
export const defaultPdfInfoDeps: PdfInfoDeps = {
  run: async (path) => {
    const { stdout } = await execFileAsync("pdfinfo", [path], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    });
    return String(stdout);
  },
};

/** Reads the page count from `pdfinfo` output; undefined when absent or not positive. */
export function parsePdfInfoPages(stdout: string): number | undefined {
  const match = /^Pages:\s+(\d+)\s*$/m.exec(stdout);
  if (!match) return undefined;
  const pages = Number.parseInt(match[1], 10);
  return Number.isInteger(pages) && pages > 0 ? pages : undefined;
}

/** Page count of the PDF at `path`; undefined when `pdfinfo` fails or reports none. */
export async function pdfPageCount(
  path: string,
  deps: PdfInfoDeps = defaultPdfInfoDeps,
): Promise<number | undefined> {
  try {
    const stdout = await deps.run(path);
    return parsePdfInfoPages(stdout);
  } catch (error) {
    logger.debug(`pdfinfo failed for ${path}: ${errorMessage(error)}`);
    return undefined;
  }
}
