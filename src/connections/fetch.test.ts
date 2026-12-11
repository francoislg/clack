import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  issueCallContext,
  resetCallContextsForTesting,
  withCallContext,
  type CallContextEntry,
} from "./callContext.js";
import type { TurnContext } from "../plugins-sdk/sdk.js";
import {
  connectionsFetch,
  connectionsFetchBytes,
  MAX_CONNECTION_RESPONSE_BYTES,
  type ConnectionsFetchInit,
} from "./fetch.js";
import {
  getFeature,
  getProvider,
  type RegisteredFeature,
  type RegisteredProvider,
} from "./registry.js";
import { getConnection, markConnectionExpired, type ConnectionGrant } from "./store.js";
import type { ConnectionHttpDeps } from "./tokenEndpoint.js";
import { getAccessToken } from "./tokens.js";

vi.mock("./store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store.js")>()),
  getConnection: vi.fn(),
  markConnectionExpired: vi.fn(),
}));
vi.mock("./registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./registry.js")>()),
  getProvider: vi.fn(),
  getFeature: vi.fn(),
}));
vi.mock("./tokens.js", () => ({ getAccessToken: vi.fn() }));

const TOKEN = "access-secret-token";
const URL_OK = "https://www.googleapis.com/drive/v3/files";

const PROVIDER: RegisteredProvider = {
  ownerPlugin: "google",
  spec: {
    key: "google",
    label: "Google",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    clientIdKey: "GOOGLE_CLIENT_ID",
    clientSecretKey: "GOOGLE_CLIENT_SECRET",
    baseScopes: ["openid"],
    account: { issuers: ["https://issuer.example.com"], emailClaim: "email", require: [] },
    apiHosts: ["www.googleapis.com"],
  },
};

const FEATURE: RegisteredFeature = {
  id: "google:drive",
  provider: "google",
  ownerPlugin: "google",
  key: "drive",
  label: "Drive",
  scopes: ["drive.readonly"],
  defaultWhere: ["dm", "group", "channel"],
  defaultMinRole: "member",
};

function grant(overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
  return {
    userId: "U1",
    provider: "google",
    account: "user@example.com",
    scopes: ["openid", "drive.readonly"],
    features: ["google:drive"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-10-01T00:00:00.000Z",
    secret: { iv: "iv", ciphertext: "ct", tag: "tag" },
    ...overrides,
  };
}

const ENTRY: CallContextEntry = {
  requesterId: "U1",
  conversation: "dm",
  pluginName: "google",
  feature: "google:drive",
};

describe("connectionsFetch", () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let deps: ConnectionHttpDeps;

  beforeEach(() => {
    resetCallContextsForTesting();
    vi.clearAllMocks();
    fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(
      new Response("payload", {
        status: 200,
        headers: [
          ["content-type", "application/json"],
          ["set-cookie", "a=b"],
          ["www-authenticate", "Bearer"],
          ["authorization", "Bearer leaked"],
        ],
      }),
    );
    deps = { fetch: fetchMock };
    vi.mocked(getProvider).mockReturnValue(PROVIDER);
    vi.mocked(getFeature).mockReturnValue(FEATURE);
    vi.mocked(getConnection).mockResolvedValue(grant());
    vi.mocked(getAccessToken).mockResolvedValue({
      ok: true,
      token: TOKEN,
      expiresAt: 1_800_000_000_000,
    });
  });

  async function run(
    ctx: TurnContext | unknown,
    overrides: { plugin?: string; url?: string; init?: ConnectionsFetchInit } = {},
  ) {
    return connectionsFetch(
      overrides.plugin ?? "google",
      ctx,
      "google",
      overrides.url ?? URL_OK,
      overrides.init ?? {},
      deps,
    );
  }

  async function runBytes(ctx: TurnContext | unknown) {
    return connectionsFetchBytes("google", ctx, "google", URL_OK, {}, deps);
  }

  function refusalError(result: Awaited<ReturnType<typeof connectionsFetch>>): string {
    expect(result.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    return result.ok ? "" : result.error;
  }

  it("performs the request with the bearer token and strips sensitive response headers", async () => {
    const ctx = issueCallContext(ENTRY);
    const result = await run(ctx, { init: { headers: [["accept", "application/json"]] } });

    expect(getAccessToken).toHaveBeenCalledWith("U1", "google", deps);
    expect(fetchMock).toHaveBeenCalledWith(URL_OK, {
      method: "GET",
      redirect: "manual",
      headers: [
        ["accept", "application/json"],
        ["authorization", `Bearer ${TOKEN}`],
      ],
      signal: expect.any(AbortSignal),
    });
    expect(result).toEqual({
      ok: true,
      status: 200,
      headers: [["content-type", "application/json"]],
      body: "payload",
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("refuses a made-up context", async () => {
    expect(
      refusalError(await run({ callId: "fake", requesterId: "U1", conversation: "dm" })),
    ).toContain("outside an active tool call");
  });

  it("refuses a finished context", async () => {
    const ctx = await withCallContext(ENTRY, async (c) => c);
    expect(refusalError(await run(ctx))).toContain("outside an active tool call");
  });

  it("refuses a context issued to another plugin", async () => {
    const ctx = issueCallContext(ENTRY);
    expect(refusalError(await run(ctx, { plugin: "other" }))).toContain(
      "outside an active tool call",
    );
  });

  it("refuses a context with no requester", async () => {
    const ctx = issueCallContext({ ...ENTRY, requesterId: null });
    expect(refusalError(await run(ctx))).toContain("no requesting user");
    expect(getConnection).not.toHaveBeenCalled();
  });

  it("refuses an unregistered provider", async () => {
    vi.mocked(getProvider).mockReturnValue(undefined);
    expect(refusalError(await run(issueCallContext(ENTRY)))).toContain("is not registered");
  });

  it("refuses a context with no feature", async () => {
    const { feature: _feature, ...noFeature } = ENTRY;
    expect(refusalError(await run(issueCallContext(noFeature)))).toContain(
      "does not declare a connection feature",
    );
  });

  it("refuses a feature belonging to another provider", async () => {
    vi.mocked(getFeature).mockReturnValue({ ...FEATURE, provider: "github" });
    expect(refusalError(await run(issueCallContext(ENTRY)))).toContain(
      "does not declare a connection feature",
    );
  });

  it("refuses an unusable grant with the reconnect message", async () => {
    vi.mocked(getConnection).mockResolvedValue(grant({ status: "expired" }));
    const error = refusalError(await run(issueCallContext(ENTRY)));
    expect(error).toContain("Connected accounts");
    expect(getConnection).toHaveBeenCalledWith("U1", "google");
  });

  it("uses the grantor's grant and token when the entry names a grantUserId", async () => {
    const result = await run(issueCallContext({ ...ENTRY, grantUserId: "U_GRANTOR" }));
    expect(result.ok).toBe(true);
    expect(getConnection).toHaveBeenCalledWith("U_GRANTOR", "google");
    expect(getAccessToken).toHaveBeenCalledWith("U_GRANTOR", "google", deps);
  });

  it("uses the requester's grant and token when the entry names no grantUserId", async () => {
    const result = await run(issueCallContext(ENTRY));
    expect(result.ok).toBe(true);
    expect(getConnection).toHaveBeenCalledWith("U1", "google");
    expect(getAccessToken).toHaveBeenCalledWith("U1", "google", deps);
  });

  it("refuses a non-https URL", async () => {
    expect(
      refusalError(await run(issueCallContext(ENTRY), { url: "http://www.googleapis.com/x" })),
    ).toContain("must be https");
  });

  it("refuses a host outside apiHosts", async () => {
    expect(
      refusalError(await run(issueCallContext(ENTRY), { url: "https://evil.example.com/x" })),
    ).toContain("must be https");
  });

  it("refuses a URL with a non-default port", async () => {
    expect(
      refusalError(
        await run(issueCallContext(ENTRY), { url: "https://www.googleapis.com:8443/x" }),
      ),
    ).toContain("default port");
  });

  it("refuses a response body larger than the limit", async () => {
    const chunkSize = MAX_CONNECTION_RESPONSE_BYTES / 2 + 1;
    let sent = 0;
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      cancel,
      pull(controller) {
        if (sent === 3) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(new Uint8Array(chunkSize));
      },
    });
    fetchMock.mockResolvedValue(new Response(stream, { status: 200 }));
    const result = await run(issueCallContext(ENTRY));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("25 MB") });
    expect(cancel).toHaveBeenCalled();
  });

  it("returns a body of exactly the limit", async () => {
    const chunkSize = MAX_CONNECTION_RESPONSE_BYTES / 2;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent === 2) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(new Uint8Array(chunkSize));
      },
    });
    fetchMock.mockResolvedValue(new Response(stream, { status: 200 }));
    const result = await run(issueCallContext(ENTRY));
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.body).toHaveLength(MAX_CONNECTION_RESPONSE_BYTES);
  });

  it("refuses a body one byte over the limit", async () => {
    const chunks = [MAX_CONNECTION_RESPONSE_BYTES / 2, MAX_CONNECTION_RESPONSE_BYTES / 2 + 1];
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const size = chunks[sent];
        if (size === undefined) {
          controller.close();
          return;
        }
        sent += 1;
        controller.enqueue(new Uint8Array(size));
      },
    });
    fetchMock.mockResolvedValue(new Response(stream, { status: 200 }));
    const result = await run(issueCallContext(ENTRY));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("25 MB") });
  });

  it("returns a multi-chunk body intact", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("héllo "));
        controller.enqueue(encoder.encode("wörld"));
        controller.close();
      },
    });
    fetchMock.mockResolvedValue(new Response(stream, { status: 200 }));
    const result = await run(issueCallContext(ENTRY));
    expect(result).toEqual({
      ok: true,
      status: 200,
      headers: expect.any(Array),
      body: "héllo wörld",
    });
  });

  it("matches apiHosts case-insensitively", async () => {
    const result = await run(issueCallContext(ENTRY), { url: "https://WWW.GoogleAPIs.com/x" });
    expect(result.ok).toBe(true);
  });

  it("refuses an authorization init header", async () => {
    const error = refusalError(
      await run(issueCallContext(ENTRY), { init: { headers: [["Authorization", "Bearer x"]] } }),
    );
    expect(error).toContain("authorization");
    expect(getAccessToken).not.toHaveBeenCalled();
  });

  it.each(["expired", "no_grant"] as const)(
    "returns the reconnect error when the token is %s",
    async (reason) => {
      vi.mocked(getAccessToken).mockResolvedValue({ ok: false, reason });
      const error = refusalError(await run(issueCallContext(ENTRY)));
      expect(error).toContain("Connected accounts");
    },
  );

  it("forwards the request method and body", async () => {
    await run(issueCallContext(ENTRY), { init: { method: "POST", body: '{"name":"x"}' } });
    expect(fetchMock).toHaveBeenCalledWith(
      URL_OK,
      expect.objectContaining({ method: "POST", body: '{"name":"x"}' }),
    );
  });

  it("returns an error when getting the access token throws", async () => {
    vi.mocked(getAccessToken).mockRejectedValue(new Error("token endpoint unreachable"));
    const error = refusalError(await run(issueCallContext(ENTRY)));
    expect(error).toBe("Could not get a Google access token: token endpoint unreachable");
  });

  it.each([401, 503])(
    "returns a %s from the resource API without expiring the grant",
    async (status) => {
      fetchMock.mockResolvedValue(new Response("nope", { status }));
      const result = await run(issueCallContext(ENTRY));
      expect(result).toEqual({ ok: true, status, headers: expect.any(Array), body: "nope" });
      expect(markConnectionExpired).not.toHaveBeenCalled();
    },
  );

  it("returns a network error without the token", async () => {
    fetchMock.mockRejectedValue(new Error("socket hang up"));
    const result = await run(issueCallContext(ENTRY));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("socket hang up") });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  describe("connectionsFetchBytes", () => {
    const PDF_BYTES = [0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00];

    it("returns a non-UTF-8 body byte for byte", async () => {
      fetchMock.mockResolvedValue(new Response(new Uint8Array(PDF_BYTES), { status: 200 }));
      const result = await runBytes(issueCallContext(ENTRY));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("expected ok");
      expect(Buffer.isBuffer(result.body)).toBe(true);
      expect([...result.body]).toEqual(PDF_BYTES);
    });

    it("leaves connectionsFetch returning a decoded string body", async () => {
      fetchMock.mockResolvedValue(new Response(new Uint8Array(PDF_BYTES), { status: 200 }));
      const result = await run(issueCallContext(ENTRY));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("expected ok");
      expect(typeof result.body).toBe("string");
      expect(result.body).toBe(new TextDecoder().decode(new Uint8Array(PDF_BYTES)));
    });

    it("refuses a body over the limit with the error naming the limit", async () => {
      const chunks = [MAX_CONNECTION_RESPONSE_BYTES / 2, MAX_CONNECTION_RESPONSE_BYTES / 2 + 1];
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          const size = chunks[sent];
          if (size === undefined) {
            controller.close();
            return;
          }
          sent += 1;
          controller.enqueue(new Uint8Array(size));
        },
      });
      fetchMock.mockResolvedValue(new Response(stream, { status: 200 }));
      const result = await runBytes(issueCallContext(ENTRY));
      expect(result).toEqual({
        ok: false,
        error: "The google response is larger than 25 MB, so it was not read.",
      });
    });

    it("refuses a finished context like connectionsFetch", async () => {
      const ctx = await withCallContext(ENTRY, async (c) => c);
      const result = await runBytes(ctx);
      expect(result.ok).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result).toEqual(await run(ctx));
      if (result.ok) throw new Error("expected refusal");
      expect(result.error).toContain("outside an active tool call");
    });
  });
});
