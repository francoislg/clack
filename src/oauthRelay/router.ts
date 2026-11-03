import { createHash, timingSafeEqual } from "node:crypto";
import type { z } from "zod";
import { claimBodyZod, parseCallback, statesBodyZod } from "./callbackInput.js";
import { SECURITY_HEADERS, pickLang, type Lang, type PageOutcome } from "./pages.js";
import type { RelayResultValue, RelayStore } from "./store.js";

export interface RelayRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: { authorization?: string; acceptLanguage?: string };
  body: string | null;
}

export interface RelayResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface RouterDeps {
  secretSha256: string;
  store: RelayStore;
  pages: (outcome: PageOutcome, lang: Lang) => string;
  log: (line: string) => void;
}

interface Routed {
  route: string;
  outcome: string;
  response: RelayResponse;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function empty(status: number): RelayResponse {
  return { status, headers: { ...SECURITY_HEADERS }, body: "" };
}

function html(status: number, body: string): RelayResponse {
  return {
    status,
    headers: { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8" },
    body,
  };
}

function json(status: number, value: unknown): RelayResponse {
  return {
    status,
    headers: { ...SECURITY_HEADERS, "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

function parseBody<T>(body: string | null, schema: z.ZodType<T>): T | null {
  if (body === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function createRouter(deps: RouterDeps): (req: RelayRequest) => RelayResponse {
  const expected = Buffer.from(deps.secretSha256, "utf8");

  const authorized = (header: string | undefined): boolean => {
    if (header === undefined || !header.startsWith("Bearer ")) return false;
    const token = header.slice("Bearer ".length);
    if (token === "") return false;
    const actual = Buffer.from(sha256Hex(token), "utf8");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };

  const callback = (req: RelayRequest): Routed => {
    const lang = pickLang(req.headers.acceptLanguage);
    const parsed = parseCallback(req.query);
    if (parsed.kind === "invalid") {
      return {
        route: "/callback",
        outcome: "invalid",
        response: html(400, deps.pages("invalid", lang)),
      };
    }
    const result: RelayResultValue =
      parsed.kind === "code" ? { code: parsed.code } : { error: parsed.error };
    const recorded = deps.store.record(sha256Hex(parsed.state), result);
    if (recorded === "unknown") {
      return {
        route: "/callback",
        outcome: "unknown",
        response: html(410, deps.pages("expired", lang)),
      };
    }
    const page: PageOutcome =
      parsed.kind === "code"
        ? "connected"
        : parsed.error === "access_denied"
          ? "cancelled"
          : "error";
    return { route: "/callback", outcome: recorded, response: html(200, deps.pages(page, lang)) };
  };

  const states = (req: RelayRequest): Routed => {
    if (!authorized(req.headers.authorization)) {
      return { route: "/states", outcome: "unauthorized", response: empty(401) };
    }
    const body = parseBody(req.body, statesBodyZod);
    if (body === null) return { route: "/states", outcome: "bad_body", response: empty(400) };
    deps.store.register(body.hash);
    return { route: "/states", outcome: "registered", response: empty(204) };
  };

  const claim = (req: RelayRequest): Routed => {
    if (!authorized(req.headers.authorization)) {
      return { route: "/claim", outcome: "unauthorized", response: empty(401) };
    }
    const body = parseBody(req.body, claimBodyZod);
    if (body === null) return { route: "/claim", outcome: "bad_body", response: empty(400) };
    const results = deps.store.claim(body.hashes);
    return {
      route: "/claim",
      outcome: `claimed:${results.length}`,
      response: json(200, { results }),
    };
  };

  const dispatch = (req: RelayRequest): Routed => {
    if (req.method === "GET" && req.path === "/healthz") {
      return {
        route: "/healthz",
        outcome: "ok",
        response: {
          status: 200,
          headers: { ...SECURITY_HEADERS, "content-type": "text/plain" },
          body: "ok",
        },
      };
    }
    if (req.method === "GET" && req.path === "/callback") return callback(req);
    if (req.method === "POST" && req.path === "/states") return states(req);
    if (req.method === "POST" && req.path === "/claim") return claim(req);
    return { route: "other", outcome: "not_found", response: empty(404) };
  };

  return (req) => {
    const { route, outcome, response } = dispatch(req);
    const method = /^[A-Z]{1,10}$/.test(req.method) ? req.method : "OTHER";
    deps.log(`oauth-relay ${method} ${route} ${response.status} ${outcome}`);
    return response;
  };
}
