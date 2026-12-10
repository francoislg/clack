import { describe, expect, it } from "vitest";
import type { RepoServiceStatus } from "./lifecycle.js";
import { buildRepoServicesPromptSection, renderRepoServicesEnv } from "./runContext.js";

const loopbackMongo: RepoServiceStatus = {
  name: "mongo",
  image: "mongo:7",
  ready: true,
  host: "127.0.0.1",
  port: 41873,
  runEnv: { ACME_DB_URL: "mongodb://{host}:{port}" },
};

const unavailableRedis: RepoServiceStatus = {
  name: "redis",
  image: "redis:7",
  ready: false,
  reason: "image pull failed",
};

describe("renderRepoServicesEnv", () => {
  it("renders a loopback service's runEnv and the slot", () => {
    expect(renderRepoServicesEnv([loopbackMongo], "acme-feat-x")).toEqual({
      CLACK_SERVICE_SLOT: "acme-feat-x",
      ACME_DB_URL: "mongodb://127.0.0.1:41873",
    });
  });

  it("uses a network-style host", () => {
    const status: RepoServiceStatus = {
      ...loopbackMongo,
      host: "clack-svc-repo-acme-mongo",
      port: 27017,
    };
    expect(renderRepoServicesEnv([status], "s")).toEqual({
      CLACK_SERVICE_SLOT: "s",
      ACME_DB_URL: "mongodb://clack-svc-repo-acme-mongo:27017",
    });
  });

  it("replaces every occurrence of a placeholder in one value", () => {
    const status: RepoServiceStatus = {
      ...loopbackMongo,
      runEnv: { PAIR: "{host}:{port},{host}:{port}" },
    };
    expect(renderRepoServicesEnv([status], "s").PAIR).toBe("127.0.0.1:41873,127.0.0.1:41873");
  });

  it("omits an unavailable service's env", () => {
    expect(renderRepoServicesEnv([loopbackMongo, unavailableRedis], "s")).toEqual({
      CLACK_SERVICE_SLOT: "s",
      ACME_DB_URL: "mongodb://127.0.0.1:41873",
    });
  });

  it("returns an empty object for no services", () => {
    expect(renderRepoServicesEnv([], "s")).toEqual({});
  });
});

describe("buildRepoServicesPromptSection", () => {
  it("describes a ready service with its env keys and the slot", () => {
    const section = buildRepoServicesPromptSection([loopbackMongo], "acme-feat-x");
    expect(section.startsWith("\n\nSERVICES (")).toBe(true);
    expect(section).toContain("- mongo → 127.0.0.1:41873 (mongo:7); env: ACME_DB_URL");
    expect(section).toContain("Slot key: CLACK_SERVICE_SLOT=acme-feat-x");
    expect(section).toContain("Do not start, stop or remove service containers.");
    expect(section).not.toContain("UNAVAILABLE");
    expect(section).not.toContain("An unavailable service's env vars are not set");
  });

  it("shows an unavailable service and the extra line", () => {
    const section = buildRepoServicesPromptSection([loopbackMongo, unavailableRedis], "s");
    expect(section).toContain("- redis → UNAVAILABLE: image pull failed");
    expect(
      section.endsWith(
        "An unavailable service's env vars are not set: work around it or report it via report_status.",
      ),
    ).toBe(true);
  });

  it("shows env: none for a ready service without runEnv", () => {
    const status: RepoServiceStatus = { ...loopbackMongo, runEnv: {} };
    expect(buildRepoServicesPromptSection([status], "s")).toContain(
      "- mongo → 127.0.0.1:41873 (mongo:7); env: none",
    );
  });

  it("returns an empty string for no services", () => {
    expect(buildRepoServicesPromptSection([], "s")).toBe("");
  });
});
