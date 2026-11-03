import { describe, it, expect, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { SECURITY_HEADERS, createPages } from "./pages.js";
import { createRouter, type RelayRequest, type RelayResponse } from "./router.js";
import { createRelayStore } from "./store.js";

const SECRET = "relay-secret-token";
const STATE_1 = "A".repeat(43);
const STATE_2 = "B".repeat(43);
const CODE = "auth-code-123";

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

describe("createRouter", () => {
  let log: ReturnType<typeof vi.fn<(line: string) => void>>;
  let route: (req: RelayRequest) => RelayResponse;

  function request(overrides: Partial<RelayRequest>): RelayResponse {
    return route({
      method: "GET",
      path: "/",
      query: new URLSearchParams(),
      headers: {},
      body: null,
      ...overrides,
    });
  }

  function callback(params: string, acceptLanguage?: string): RelayResponse {
    return request({
      path: "/callback",
      query: new URLSearchParams(params),
      headers: acceptLanguage === undefined ? {} : { acceptLanguage },
    });
  }

  function post(path: string, body: string | null, token: string | null = SECRET): RelayResponse {
    return request({
      method: "POST",
      path,
      body,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
    });
  }

  function register(state: string): RelayResponse {
    return post("/states", JSON.stringify({ hash: sha256(state) }));
  }

  function claim(state: string, token: string = SECRET): RelayResponse {
    return post("/claim", JSON.stringify({ hashes: [sha256(state)] }), token);
  }

  beforeEach(() => {
    log = vi.fn<(line: string) => void>();
    route = createRouter({
      secretSha256: sha256(SECRET),
      store: createRelayStore({ now: () => 5_000_000 }),
      pages: createPages({ teamId: "T123", appId: "A456" }),
      log,
    });
  });

  it("answers healthz", () => {
    const res = request({ path: "/healthz" });
    expect(res.status).toBe(200);
    expect(res.body).toBe("ok");
    expect(res.headers["content-type"]).toBe("text/plain");
  });

  it("returns 404 with an empty body for an unknown path", () => {
    const res = request({ path: "/nope" });
    expect(res.status).toBe(404);
    expect(res.body).toBe("");
  });

  it("returns 404 for POST /callback", () => {
    expect(request({ method: "POST", path: "/callback", body: "{}" }).status).toBe(404);
  });

  it("rejects a wrong secret on /claim without touching the store", () => {
    register(STATE_1);
    callback(`code=${CODE}&state=${STATE_1}`);
    const denied = claim(STATE_1, "wrong-secret");
    expect(denied.status).toBe(401);
    expect(denied.body).toBe("");
    expect(JSON.parse(claim(STATE_1).body)).toEqual({
      results: [{ hash: sha256(STATE_1), code: CODE }],
    });
  });

  it("rejects a missing bearer", () => {
    expect(post("/states", JSON.stringify({ hash: sha256(STATE_1) }), null).status).toBe(401);
    expect(
      request({
        method: "POST",
        path: "/claim",
        body: JSON.stringify({ hashes: [sha256(STATE_1)] }),
        headers: { authorization: SECRET },
      }).status,
    ).toBe(401);
  });

  it("rejects a body with an unknown field, an invalid JSON body and a missing body", () => {
    expect(post("/states", JSON.stringify({ hash: sha256(STATE_1), extra: 1 })).status).toBe(400);
    expect(post("/claim", "{not json").status).toBe(400);
    expect(post("/claim", null).status).toBe(400);
  });

  it("registers with 204", () => {
    const res = register(STATE_1);
    expect(res.status).toBe(204);
    expect(res.body).toBe("");
  });

  it("answers an unknown state with the expired page and stores nothing", () => {
    const res = callback(`code=${CODE}&state=${STATE_1}`);
    expect(res.status).toBe(410);
    expect(res.body).toContain("Link expired");
    register(STATE_1);
    expect(JSON.parse(claim(STATE_1).body)).toEqual({ results: [] });
  });

  it("stores a code for a registered state, claimable once", () => {
    register(STATE_1);
    const res = callback(`code=${CODE}&state=${STATE_1}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.body).toContain("Connected");
    expect(JSON.parse(claim(STATE_1).body)).toEqual({
      results: [{ hash: sha256(STATE_1), code: CODE }],
    });
    expect(JSON.parse(claim(STATE_1).body)).toEqual({ results: [] });
  });

  it("renders the French page when asked", () => {
    register(STATE_1);
    expect(callback(`code=${CODE}&state=${STATE_1}`, "fr-CA,en;q=0.8").body).toContain(
      "Connexion réussie",
    );
  });

  it("shows the cancelled page for access_denied and hands the error to claim", () => {
    register(STATE_1);
    const res = callback(`error=access_denied&state=${STATE_1}`);
    expect(res.status).toBe(200);
    expect(res.body).toContain("Connection cancelled");
    expect(JSON.parse(claim(STATE_1).body)).toEqual({
      results: [{ hash: sha256(STATE_1), error: "access_denied" }],
    });
  });

  it("shows the error page for other provider errors", () => {
    register(STATE_1);
    expect(callback(`error=server_error&state=${STATE_1}`).body).toContain("Connection failed");
  });

  it("answers a malformed code with the invalid page and stores nothing", () => {
    register(STATE_1);
    const res = callback(`code=${encodeURIComponent("a<b")}&state=${STATE_1}`);
    expect(res.status).toBe(400);
    expect(res.body).toContain("Invalid link");
    expect(JSON.parse(claim(STATE_1).body)).toEqual({ results: [] });
  });

  it("answers an unknown error value with the invalid page and stores nothing", () => {
    register(STATE_1);
    const res = callback(`error=${encodeURIComponent("<script>")}&state=${STATE_1}`);
    expect(res.status).toBe(400);
    expect(res.body).toContain("Invalid link");
    expect(JSON.parse(claim(STATE_1).body)).toEqual({ results: [] });
  });

  it("keeps the first callback's result", () => {
    register(STATE_1);
    callback(`code=first&state=${STATE_1}`);
    const second = callback(`code=second&state=${STATE_1}`);
    expect(second.status).toBe(200);
    expect(JSON.parse(claim(STATE_1).body)).toEqual({
      results: [{ hash: sha256(STATE_1), code: "first" }],
    });
  });

  it("never reflects extra query input into the page", () => {
    register(STATE_1);
    register(STATE_2);
    const plain = callback(`code=c&state=${STATE_1}`);
    const extra = callback(
      `code=c&state=${STATE_2}&x=${encodeURIComponent("<b>hi</b>")}&error_description=${encodeURIComponent("<i>")}`,
    );
    expect(extra.body).toBe(plain.body);
    const unknownPlain = callback(`code=c&state=${"C".repeat(43)}`);
    const unknownExtra = callback(
      `code=c&state=${"D".repeat(43)}&x=${encodeURIComponent("<b>hi</b>")}`,
    );
    expect(unknownExtra.body).toBe(unknownPlain.body);
  });

  it("carries every security header on every response", () => {
    register(STATE_1);
    const responses = [
      request({ path: "/healthz" }),
      request({ path: "/nope" }),
      callback(`code=${CODE}&state=${STATE_1}`),
      callback("code=bad"),
      register(STATE_2),
      claim(STATE_1),
      claim(STATE_1, "wrong"),
      post("/claim", "{"),
    ];
    for (const res of responses) {
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        expect(res.headers[name]).toBe(value);
      }
    }
  });

  it("takes the ids from config even when the query carries team, app or redirect", () => {
    register(STATE_1);
    const res = callback(
      `code=${CODE}&state=${STATE_1}&team=T999&app=A999&redirect=${encodeURIComponent("https://evil.example")}`,
    );
    expect(res.body).toContain("team=T123");
    expect(res.body).toContain("app=A456");
    expect(res.body).not.toContain("T999");
    expect(res.body).not.toContain("A999");
    expect(res.body).not.toContain("evil.example");
  });

  it("logs one fixed line per request and never the code, state, hash or secret", () => {
    register(STATE_1);
    callback(`code=${CODE}&state=${STATE_1}`);
    claim(STATE_1);
    claim(STATE_1, "wrong");
    request({ path: "/nope" });
    const lines = log.mock.calls.map(([line]) => line);
    expect(lines).toEqual([
      "oauth-relay POST /states 204 registered",
      "oauth-relay GET /callback 200 stored",
      "oauth-relay POST /claim 200 claimed:1",
      "oauth-relay POST /claim 401 unauthorized",
      "oauth-relay GET other 404 not_found",
    ]);
    const joined = lines.join("\n");
    for (const secret of [CODE, STATE_1, sha256(STATE_1), SECRET, sha256(SECRET)]) {
      expect(joined).not.toContain(secret);
    }
  });
});
