import { describe, it, expect } from "vitest";
import { createPages, pickLang, type Lang, type PageOutcome } from "./pages.js";

const OUTCOMES: PageOutcome[] = ["connected", "cancelled", "error", "expired", "invalid"];
const LANGS: Lang[] = ["en", "fr"];

describe("createPages", () => {
  it("links to the configured team and app", () => {
    const pages = createPages({ teamId: "T123", appId: "A456" });
    const page = pages("connected", "en");
    expect(page).toContain('content="0;url=slack://app?team=T123&amp;id=A456&amp;tab=home"');
    expect(page).toContain('href="https://slack.com/app_redirect?app=A456&amp;team=T123"');
  });

  it("adds the deep-link refresh only on connected, cancelled and error", () => {
    const pages = createPages({ teamId: "T123", appId: "A456" });
    for (const lang of LANGS) {
      for (const outcome of OUTCOMES) {
        const hasRefresh = pages(outcome, lang).includes('http-equiv="refresh"');
        expect(hasRefresh).toBe(["connected", "cancelled", "error"].includes(outcome));
      }
    }
  });

  it("renders French copy", () => {
    const pages = createPages({ teamId: "T123", appId: "A456" });
    const page = pages("expired", "fr");
    expect(page).toContain('<html lang="fr">');
    expect(page).toContain("Lien expiré");
    expect(page).toContain("Retour à Slack");
  });

  it("never includes a script", () => {
    const pages = createPages({ teamId: "T123", appId: "A456" });
    for (const lang of LANGS) {
      for (const outcome of OUTCOMES) expect(pages(outcome, lang)).not.toContain("<script");
    }
  });

  it("escapes the ids", () => {
    const pages = createPages({ teamId: 'T"<x>', appId: "A1" });
    const page = pages("connected", "en");
    expect(page).not.toContain("<x>");
    expect(page).not.toContain('T"');
  });
});

describe("pickLang", () => {
  it("picks the first supported primary subtag", () => {
    expect(pickLang("fr-CA,en;q=0.8")).toBe("fr");
    expect(pickLang("en-US,fr")).toBe("en");
    expect(pickLang("de,fr;q=0.5")).toBe("fr");
  });

  it("defaults to en", () => {
    expect(pickLang(undefined)).toBe("en");
    expect(pickLang("de")).toBe("en");
  });
});
