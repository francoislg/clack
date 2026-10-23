import type { ClackSdk } from "../../plugins-sdk/sdk.js";
import { DOCS_FEATURE_KEY, DRIVE_READONLY_SCOPE, GOOGLE_PROVIDER_KEY } from "./constants.js";

export type ProviderSpec = Parameters<ClackSdk["registerConnectionProvider"]>[0];
export type FeatureSpec = Parameters<ClackSdk["registerConnectionFeature"]>[0];

/** Builds the Google connection provider, restricted to accounts of `workspaceDomain`. */
export function buildGoogleProvider(workspaceDomain: string): ProviderSpec {
  return {
    key: GOOGLE_PROVIDER_KEY,
    label: "Google",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    revokeUrl: "https://oauth2.googleapis.com/revoke",
    clientIdKey: "GOOGLE_OAUTH_CLIENT_ID",
    clientSecretKey: "GOOGLE_OAUTH_CLIENT_SECRET",
    baseScopes: ["openid", "email"],
    authorizeParams: [
      ["access_type", "offline"],
      ["prompt", "consent"],
      ["include_granted_scopes", "true"],
      ["hd", workspaceDomain],
    ],
    account: {
      emailClaim: "email",
      require: [
        { claim: "hd", equals: workspaceDomain },
        { claim: "email_verified", equals: true },
      ],
    },
    apiHosts: ["www.googleapis.com", "docs.googleapis.com"],
  };
}

/** Builds the Google Docs read feature with the given label. */
export function buildDocsFeature(label: string): FeatureSpec {
  return {
    provider: GOOGLE_PROVIDER_KEY,
    key: DOCS_FEATURE_KEY,
    label,
    scopes: [DRIVE_READONLY_SCOPE],
  };
}
