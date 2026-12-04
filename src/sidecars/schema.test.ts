import { describe, expect, it } from "vitest";
import { sidecarsFileZod } from "./schema.js";

type RawValue = string | number | boolean | string[];
interface RawEntry {
  [key: string]: RawValue;
}
interface RawFile {
  [name: string]: RawEntry;
}

const DIGEST = "a".repeat(64);

function iap(overrides: RawEntry = {}): RawEntry {
  return {
    kind: "googleIap",
    port: 8080,
    upstream: "https://metabase.example.com",
    allow: ["GET *", "POST /api/dataset*"],
    credential: "sa.json",
    ...overrides,
  };
}

function header(overrides: RawEntry = {}): RawEntry {
  return {
    kind: "header",
    port: 8081,
    upstream: "http://api.example.com:9000/",
    allow: ["* *"],
    credential: "token.txt",
    header: "X-Api-Key",
    format: "Bearer {secret}",
    ...overrides,
  };
}

function oauth(overrides: RawEntry = {}): RawEntry {
  return {
    kind: "oauthClientCredentials",
    port: 8083,
    upstream: "https://mcp.linear.app",
    allow: ["* /mcp*"],
    credential: "app.json",
    tokenUrl: "https://api.linear.app/oauth/token",
    scope: "read,write",
    ...overrides,
  };
}

function custom(overrides: RawEntry = {}): RawEntry {
  return { kind: "custom", port: 8082, ...overrides };
}

function parse(file: RawFile) {
  return sidecarsFileZod.safeParse(file);
}

const NAME = "sidecar names are 1-24 lowercase letters";
const ALLOW = 'allow rule must be "<METHOD> <path glob>"';
const UPSTREAM = "upstream must be an origin";
const CREDENTIAL = "credential must be a plain file name";
const EXACTLY_ONE = "custom entry needs exactly one of build or image";
const BUILD = "build must be a folder under data/sidecars/";
const IMAGE = "image needs a pinned tag other than latest, or a digest";
const TOKEN_URL = "tokenUrl must be an https URL with no credentials";

const refusals: [string, RawFile, string][] = [
  ["an uppercase name", { Metabase: iap() }, NAME],
  ["a 25-char name", { ["a".repeat(25)]: iap() }, NAME],
  ["a name starting with a digit", { "1abc": iap() }, NAME],
  ["an unknown kind", { x: iap({ kind: "other" }) }, "Invalid discriminator value"],
  ["an unknown extra key", { x: iap({ extra: true }) }, "extra"],
  ["a bare method allow rule", { x: iap({ allow: ["PUT"] }) }, ALLOW],
  ["a lowercase method allow rule", { x: iap({ allow: ["get *"] }) }, ALLOW],
  ["an upstream with a path", { x: iap({ upstream: "https://h/x" }) }, UPSTREAM],
  ["an ftp upstream", { x: iap({ upstream: "ftp://h" }) }, UPSTREAM],
  ["an upstream with user:pass", { x: iap({ upstream: "https://user:pass@h" }) }, UPSTREAM],
  ["an empty allow list", { x: iap({ allow: [] }) }, "expected array to have >=1 items"],
  ["port 0", { x: iap({ port: 0 }) }, "expected number to be >=1"],
  ["port 65536", { x: iap({ port: 65536 }) }, "expected number to be <=65535"],
  ["a non-integer port", { x: iap({ port: 8080.5 }) }, "expected int, received number"],
  ["credential ../x", { x: iap({ credential: "../x" }) }, CREDENTIAL],
  ["credential a/b", { x: iap({ credential: "a/b" }) }, CREDENTIAL],
  [
    "a format without {secret}",
    { x: header({ format: "Bearer" }) },
    "format must contain {secret}",
  ],
  ["an http tokenUrl", { x: oauth({ tokenUrl: "http://api.linear.app/oauth/token" }) }, TOKEN_URL],
  [
    "a tokenUrl with user:pass",
    { x: oauth({ tokenUrl: "https://id:secret@api.linear.app/oauth/token" }) },
    TOKEN_URL,
  ],
  ["a blank scope", { x: oauth({ scope: "  " }) }, "scope must name at least one scope"],
  ["custom with build and image", { x: custom({ build: "b", image: "v/t:1" }) }, EXACTLY_ONE],
  ["custom with neither build nor image", { x: custom() }, EXACTLY_ONE],
  ["build ../x", { x: custom({ build: "../x" }) }, BUILD],
  ["build /abs", { x: custom({ build: "/abs" }) }, BUILD],
  ["image with latest", { x: custom({ image: "vendor/thing:latest" }) }, IMAGE],
  ["image with no tag", { x: custom({ image: "vendor/thing" }) }, IMAGE],
  ["image with a registry port and no tag", { x: custom({ image: "host:5000/thing" }) }, IMAGE],
];

describe("sidecarsFileZod", () => {
  it("parses a googleIap entry with the authHeader default", () => {
    const result = parse({ "metabase-iap": iap({ audience: "aud" }) });
    expect(result.success).toBe(true);
    expect(result.data?.["metabase-iap"]).toEqual({
      ...iap({ audience: "aud" }),
      authHeader: "authorization",
    });
  });

  it("parses a header entry", () => {
    const result = parse({ api: header() });
    expect(result.success).toBe(true);
    expect(result.data?.api).toEqual(header());
  });

  it("parses an oauthClientCredentials entry with the authHeader default", () => {
    const result = parse({ linear: oauth() });
    expect(result.success).toBe(true);
    expect(result.data?.linear).toEqual({ ...oauth(), authHeader: "authorization" });
  });

  it("parses custom build and image entries", () => {
    expect(parse({ built: custom({ build: "my-proxy/v1", credential: "c.json" }) }).success).toBe(
      true,
    );
    expect(parse({ img: custom({ image: "vendor/thing:1.0" }) }).success).toBe(true);
    expect(parse({ img: custom({ image: "host:5000/thing:1.2.3" }) }).success).toBe(true);
    expect(parse({ img: custom({ image: `vendor/thing@sha256:${DIGEST}` }) }).success).toBe(true);
  });

  it.each(refusals)("refuses %s", (_label, file, message) => {
    const result = parse(file);
    expect(result.success).toBe(false);
    const messages = (result.error?.issues ?? []).map((issue) => issue.message).join("\n");
    expect(messages).toContain(message);
  });
});
