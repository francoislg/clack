import type { ProxyEntry } from "../sidecars/schema.js";
import type { OAuthTokenSource } from "./oauthTokens.js";

/** What a kind needs beyond its secret file to build its credential. */
export interface CredentialProviders {
  signer?: () => string;
  tokens?: OAuthTokenSource;
}

/** The header the proxy sets on every forwarded request. */
export async function buildCredentialHeader(
  entry: ProxyEntry,
  secret: string,
  providers: CredentialProviders,
): Promise<{ name: string; value: string }> {
  switch (entry.kind) {
    case "googleIap":
      if (providers.signer === undefined) throw new Error("googleIap entry needs a signer");
      return { name: entry.authHeader.toLowerCase(), value: `Bearer ${providers.signer()}` };
    case "oauthClientCredentials":
      if (providers.tokens === undefined) {
        throw new Error("oauthClientCredentials entry needs a token source");
      }
      return {
        name: entry.authHeader.toLowerCase(),
        value: `Bearer ${await providers.tokens.token()}`,
      };
    case "header":
      return {
        name: entry.header.toLowerCase(),
        value: entry.format.replaceAll("{secret}", secret.trim()),
      };
  }
}
