import type { GoogleIapEntry, HeaderEntry } from "../sidecars/schema.js";

/** The header the proxy sets on every forwarded request. */
export function buildCredentialHeader(
  entry: GoogleIapEntry | HeaderEntry,
  secret: string,
  signer?: () => string,
): { name: string; value: string } {
  if (entry.kind === "googleIap") {
    if (signer === undefined) throw new Error("googleIap entry needs a signer");
    return { name: entry.authHeader.toLowerCase(), value: `Bearer ${signer()}` };
  }
  return {
    name: entry.header.toLowerCase(),
    value: entry.format.replaceAll("{secret}", secret.trim()),
  };
}
