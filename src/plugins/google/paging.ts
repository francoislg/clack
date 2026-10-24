import type { GoogleResult } from "./googleApi.js";

/** Maximum characters returned in one page. */
export const PAGE_CHARS = 50_000;

/** One page of a longer text, with the offset of the next page when there is one. */
export interface Page {
  text: string;
  offset: number;
  nextOffset?: number;
  totalChars: number;
}

/** A page of at most PAGE_CHARS characters starting at `offset`, ending on a line break when one exists; an offset past the end is an error. */
export function pageOf(text: string, offset: number): GoogleResult<Page> {
  const totalChars = text.length;
  if (offset > totalChars || (offset === totalChars && totalChars > 0)) {
    return {
      ok: false,
      error: `Offset ${offset} is past the end of this text (${totalChars} characters).`,
    };
  }
  if (offset + PAGE_CHARS >= totalChars) {
    return { ok: true, value: { text: text.slice(offset), offset, totalChars } };
  }
  const limit = offset + PAGE_CHARS;
  const cut = text.lastIndexOf("\n", limit - 1);
  const end = cut > offset ? cut + 1 : limit;
  return {
    ok: true,
    value: { text: text.slice(offset, end), offset, nextOffset: end, totalChars },
  };
}

/** A page's offset, next offset (when there is one) and total length, as result fields. */
export function pageFields(page: Page): {
  offset: number;
  nextOffset?: number;
  totalChars: number;
} {
  const { offset, nextOffset, totalChars } = page;
  return { offset, ...(nextOffset !== undefined && { nextOffset }), totalChars };
}
