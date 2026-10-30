import { describe, expect, it } from "vitest";
import {
  CALENDAR_CALENDARLIST_READONLY_SCOPE,
  CALENDAR_EDIT_FEATURE_KEY,
  CALENDAR_EVENTS_READONLY_SCOPE,
  CALENDAR_EVENTS_SCOPE,
  CALENDAR_FEATURE_KEY,
  CALENDAR_FREEBUSY_SCOPE,
  DOCS_FEATURE_KEY,
  DRIVE_READONLY_SCOPE,
  GOOGLE_PROVIDER_KEY,
} from "./constants.js";
import {
  buildCalendarEditFeature,
  buildCalendarFeature,
  buildDocsFeature,
  buildGmailFeature,
  buildGoogleProvider,
} from "./provider.js";

describe("buildGoogleProvider", () => {
  it("builds the full provider spec for the workspace domain", () => {
    expect(buildGoogleProvider("example.com")).toEqual({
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
        ["hd", "example.com"],
      ],
      account: {
        issuers: ["accounts.google.com", "https://accounts.google.com"],
        emailClaim: "email",
        require: [
          { claim: "hd", equals: "example.com" },
          { claim: "email_verified", equals: true },
        ],
      },
      apiHosts: ["www.googleapis.com", "docs.googleapis.com", "gmail.googleapis.com"],
    });
  });

  it("pins the hosted domain in both the authorize params and the account checks", () => {
    const spec = buildGoogleProvider("acme.test");
    expect(spec.authorizeParams).toContainEqual(["hd", "acme.test"]);
    expect(spec.account?.require).toContainEqual({ claim: "hd", equals: "acme.test" });
  });
});

describe("buildDocsFeature", () => {
  it("builds the Docs feature with the given label", () => {
    expect(buildDocsFeature("Google Docs (read)")).toEqual({
      provider: GOOGLE_PROVIDER_KEY,
      key: DOCS_FEATURE_KEY,
      label: "Google Docs (read)",
      scopes: [DRIVE_READONLY_SCOPE],
      defaultWhere: ["dm"],
    });
  });
});

describe("buildCalendarFeature", () => {
  it("builds the Calendar read feature with the given label", () => {
    expect(buildCalendarFeature("Google Calendar (read)")).toEqual({
      provider: GOOGLE_PROVIDER_KEY,
      key: CALENDAR_FEATURE_KEY,
      label: "Google Calendar (read)",
      scopes: [
        CALENDAR_EVENTS_READONLY_SCOPE,
        CALENDAR_CALENDARLIST_READONLY_SCOPE,
        CALENDAR_FREEBUSY_SCOPE,
      ],
      defaultWhere: ["dm"],
    });
  });
});

describe("buildCalendarEditFeature", () => {
  it("builds the Calendar edit feature with the given label", () => {
    expect(buildCalendarEditFeature("Google Calendar (edit)")).toEqual({
      provider: GOOGLE_PROVIDER_KEY,
      key: CALENDAR_EDIT_FEATURE_KEY,
      label: "Google Calendar (edit)",
      scopes: [CALENDAR_EVENTS_SCOPE],
      defaultWhere: ["dm"],
    });
  });
});

describe("buildGmailFeature", () => {
  it("builds the Gmail read feature with the given label", () => {
    expect(buildGmailFeature("Gmail (read)")).toEqual({
      provider: GOOGLE_PROVIDER_KEY,
      key: "gmail",
      label: "Gmail (read)",
      scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
      defaultWhere: ["dm"],
    });
  });
});
