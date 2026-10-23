import { z } from "zod";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { GOOGLE_PROVIDER_KEY } from "../constants.js";

/** Returned when Google answers 403 or 404 for a file. */
export const NO_ACCESS_MESSAGE = "Not found or you don't have access.";

/** Returned when a Google body is not JSON or not the expected shape. */
export const UNEXPECTED_RESPONSE = "Google returned an unexpected response.";

/** Outcome of a Google API step: the value, or the error message to report. */
export type GoogleResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Error message for any other non-2xx status from a Google API. */
export function googleStatusError(status: number): string {
  return `Google returned an error (HTTP ${status}).`;
}

/** Fetch a Google API URL as the call's grant; `hideMissing` reports 403/404 as no access, after `forbidden` names a specific 403. */
export async function fetchGoogle(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  url: string,
  options: { hideMissing: boolean; forbidden?: (body: string) => string | undefined },
): Promise<GoogleResult<string>> {
  const res = await sdk.connections.fetch(ctx, GOOGLE_PROVIDER_KEY, url);
  if (!res.ok) return { ok: false, error: res.error };
  if (res.status === 403 && options.forbidden) {
    const error = options.forbidden(res.body);
    if (error !== undefined) return { ok: false, error };
  }
  if (options.hideMissing && (res.status === 403 || res.status === 404)) {
    return { ok: false, error: NO_ACCESS_MESSAGE };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: googleStatusError(res.status) };
  }
  return { ok: true, value: res.body };
}

/** Parse a Google API JSON body against `schema`; any failure is UNEXPECTED_RESPONSE. */
export function parseGoogleJson<T>(body: string, schema: z.ZodType<T>): GoogleResult<T> {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, error: UNEXPECTED_RESPONSE };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { ok: false, error: UNEXPECTED_RESPONSE };
  return { ok: true, value: parsed.data };
}
