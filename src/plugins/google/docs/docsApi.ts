import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { DOCS_DOCUMENTS_URL } from "../constants.js";
import { documentZod, type DocsTab } from "./docsSchema.js";
import { fetchGoogle, isApiDisabled, parseGoogleJson, type GoogleResult } from "../googleApi.js";

/** Returned when the Docs API is disabled for the deployment's Google Cloud project. */
export const DOCS_API_DISABLED_MESSAGE =
  "The Google Docs API is not enabled for this deployment's Google Cloud project.";

/** Fetch every tab of a Google Doc through the Docs API as the call's grant. */
export async function fetchDocumentTabs(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  id: string,
): Promise<GoogleResult<DocsTab[]>> {
  const url = `${DOCS_DOCUMENTS_URL}/${encodeURIComponent(id)}?includeTabsContent=true`;
  const fetched = await fetchGoogle(sdk, ctx, url, {
    hideMissing: true,
    forbidden: (body) => (isApiDisabled(body) ? DOCS_API_DISABLED_MESSAGE : undefined),
  });
  if (!fetched.ok) return fetched;
  const parsed = parseGoogleJson(fetched.value, documentZod);
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value.tabs };
}
