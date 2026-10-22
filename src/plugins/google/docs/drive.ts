import { z } from "zod";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { GOOGLE_PROVIDER_KEY } from "../constants.js";

/** Returned when Drive answers 403 or 404 for a file. */
export const NO_ACCESS_MESSAGE = "Not found or you don't have access.";

/** Returned when Drive refuses an export because the document is too large. */
export const EXPORT_TOO_LARGE = "This Google Doc is too large for Google to export.";

const driveErrorZod = z.object({
  error: z
    .object({
      errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    })
    .optional(),
});

/** True when a Drive error body reports `exportSizeLimitExceeded`. */
function isExportTooLarge(body: string): boolean {
  try {
    const parsed = driveErrorZod.safeParse(JSON.parse(body));
    if (!parsed.success) return false;
    return (parsed.data.error?.errors ?? []).some(
      (entry) => entry.reason === "exportSizeLimitExceeded",
    );
  } catch {
    return false;
  }
}

/** Returned when a Drive body is not JSON or not the expected shape. */
export const UNEXPECTED_RESPONSE = "Google Drive returned an unexpected response.";

/** Outcome of a Drive step: the value, or the error message to report. */
export type DriveResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Error message for any other non-2xx Drive status. */
export function driveStatusError(status: number): string {
  return `Google Drive returned an error (HTTP ${status}).`;
}

/** Fetch a Drive URL as the requester; `hideMissing` reports 403/404 as no access. */
export async function fetchDrive(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  url: string,
  options: { hideMissing: boolean },
): Promise<DriveResult<string>> {
  const res = await sdk.connections.fetch(ctx, GOOGLE_PROVIDER_KEY, url);
  if (!res.ok) return { ok: false, error: res.error };
  if (res.status === 403 && isExportTooLarge(res.body)) {
    return { ok: false, error: EXPORT_TOO_LARGE };
  }
  if (options.hideMissing && (res.status === 403 || res.status === 404)) {
    return { ok: false, error: NO_ACCESS_MESSAGE };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: driveStatusError(res.status) };
  }
  return { ok: true, value: res.body };
}

/** Parse a Drive JSON body against `schema`; any failure is UNEXPECTED_RESPONSE. */
export function parseDriveJson<T>(body: string, schema: z.ZodType<T>): DriveResult<T> {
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
