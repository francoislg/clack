import type { ClackSdk } from "../../plugins-sdk/sdk.js";
import {
  CALENDAR_CALENDARLIST_READONLY_SCOPE,
  CALENDAR_EDIT_FEATURE_KEY,
  CALENDAR_EVENTS_READONLY_SCOPE,
  CALENDAR_EVENTS_SCOPE,
  CALENDAR_FEATURE_KEY,
  CALENDAR_FREEBUSY_SCOPE,
  DOCS_FEATURE_KEY,
  DRIVE_READONLY_SCOPE,
  GMAIL_FEATURE_KEY,
  GMAIL_READONLY_SCOPE,
  GOOGLE_PROVIDER_KEY,
} from "./constants.js";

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
      issuers: ["accounts.google.com", "https://accounts.google.com"],
      emailClaim: "email",
      require: [
        { claim: "hd", equals: workspaceDomain },
        { claim: "email_verified", equals: true },
      ],
    },
    apiHosts: ["www.googleapis.com", "docs.googleapis.com", "gmail.googleapis.com"],
  };
}

/** Builds the Google Docs read feature with the given label. */
export function buildDocsFeature(label: string): FeatureSpec {
  return {
    provider: GOOGLE_PROVIDER_KEY,
    key: DOCS_FEATURE_KEY,
    label,
    scopes: [DRIVE_READONLY_SCOPE],
    defaultWhere: ["dm"],
  };
}

/** Builds the Google Calendar read feature with the given label. */
export function buildCalendarFeature(label: string): FeatureSpec {
  return {
    provider: GOOGLE_PROVIDER_KEY,
    key: CALENDAR_FEATURE_KEY,
    label,
    scopes: [
      CALENDAR_EVENTS_READONLY_SCOPE,
      CALENDAR_CALENDARLIST_READONLY_SCOPE,
      CALENDAR_FREEBUSY_SCOPE,
    ],
    defaultWhere: ["dm"],
  };
}

/** Builds the Google Calendar edit feature with the given label. */
export function buildCalendarEditFeature(label: string): FeatureSpec {
  return {
    provider: GOOGLE_PROVIDER_KEY,
    key: CALENDAR_EDIT_FEATURE_KEY,
    label,
    scopes: [CALENDAR_EVENTS_SCOPE],
    defaultWhere: ["dm"],
  };
}

/** Builds the Gmail read feature with the given label. */
export function buildGmailFeature(label: string): FeatureSpec {
  return {
    provider: GOOGLE_PROVIDER_KEY,
    key: GMAIL_FEATURE_KEY,
    label,
    scopes: [GMAIL_READONLY_SCOPE],
    defaultWhere: ["dm"],
  };
}
