import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConfig, type Config, type OAuthRelayConfig } from "../config.js";
import { stub } from "../testStubs.js";
import { decryptSecret, encryptSecret, type SealedSecret } from "./crypto.js";
import { discoverFeatureChildren } from "./featureChildrenDiscovery.js";
import { checkIdTokenAccount } from "./idToken.js";
import {
  completeClaimed,
  completeConnect,
  matchesRedirectUri,
  parseRedirect,
  pendingRelayHashes,
  redirectUri,
  resetPendingConnectsForTesting,
  revokeConnection,
  setRelayCompletionListener,
  startConnect,
  type RelayCompletion,
} from "./oauth.js";
import { registerRelayState } from "./relayClient.js";
import {
  getFeature,
  getProvider,
  type RegisteredFeature,
  type RegisteredProvider,
} from "./registry.js";
import { readSecretsKey } from "./secretsKey.js";
import {
  connectionKey,
  deleteConnection,
  getConnection,
  upsertConnection,
  type ConnectionGrant,
} from "./store.js";
import {
  clientCredentials,
  postTokenEndpoint,
  setClientCredentials,
  TokenEndpointError,
  type TokenResponse,
} from "./tokenEndpoint.js";
import { forgetConnectionTokens } from "./tokens.js";

vi.mock("./registry.js", () => ({ getProvider: vi.fn(), getFeature: vi.fn() }));
vi.mock("./store.js", () => ({
  connectionKey: vi.fn(),
  getConnection: vi.fn(),
  upsertConnection: vi.fn(),
  deleteConnection: vi.fn(),
}));
vi.mock("./crypto.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./crypto.js")>()),
  encryptSecret: vi.fn(),
  decryptSecret: vi.fn(),
}));
vi.mock("./secretsKey.js", () => ({ readSecretsKey: vi.fn() }));
vi.mock("./idToken.js", () => ({ checkIdTokenAccount: vi.fn() }));
vi.mock("./tokenEndpoint.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tokenEndpoint.js")>()),
  postTokenEndpoint: vi.fn(),
  clientCredentials: vi.fn(),
  setClientCredentials: vi.fn(),
}));
vi.mock("./tokens.js", () => ({ forgetConnectionTokens: vi.fn() }));
vi.mock("./featureChildrenDiscovery.js", () => ({
  discoverFeatureChildren: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../secretRedaction.js", () => ({ registerSecret: vi.fn() }));
vi.mock("../config.js", () => ({ getConfig: vi.fn() }));
vi.mock("./relayClient.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./relayClient.js")>()),
  registerRelayState: vi.fn(),
  claimRelayResults: vi.fn(),
}));
const relayPoller = vi.hoisted(() => ({ ensureRunning: vi.fn(), stop: vi.fn() }));
vi.mock("./relayPoller.js", () => ({ createRelayPoller: vi.fn(() => relayPoller) }));

const KEY = Buffer.alloc(32, 1);
const AAD = "aad-U1-google";
const START = new Date("2026-10-21T12:00:00.000Z");
const SEALED: SealedSecret = { iv: "bmV3", ciphertext: "bmV3", tag: "bmV3" };
const OLD_SEALED: SealedSecret = { iv: "b2xk", ciphertext: "b2xk", tag: "b2xk" };

const PROVIDER: RegisteredProvider = {
  ownerPlugin: "google",
  spec: {
    key: "google",
    label: "Google",
    authorizeUrl: "https://accounts.example.com/auth",
    tokenUrl: "https://oauth.example.com/token",
    revokeUrl: "https://oauth.example.com/revoke",
    clientIdKey: "CLIENT_ID",
    clientSecretKey: "CLIENT_SECRET",
    baseScopes: ["openid", "email"],
    authorizeParams: [["access_type", "offline"]],
    account: {
      issuers: ["https://accounts.example.com"],
      emailClaim: "email",
      require: [{ claim: "hd", equals: "example.com" }],
    },
    apiHosts: ["api.example.com"],
  },
};

const CALLBACK_PROVIDER: RegisteredProvider = {
  ...PROVIDER,
  spec: { ...PROVIDER.spec, redirectPath: "/callback" },
};

const { clientSecretKey: _secretKey, account: _account, ...PUBLIC_SPEC } = PROVIDER.spec;
const PUBLIC_PROVIDER: RegisteredProvider = { ...PROVIDER, spec: PUBLIC_SPEC };

const FEATURES: { [id: string]: RegisteredFeature } = {
  "google:docs": {
    id: "google:docs",
    provider: "google",
    ownerPlugin: "google",
    key: "docs",
    label: "Docs",
    scopes: ["docs.read"],
    defaultWhere: ["dm", "group", "channel"],
    defaultMinRole: "member",
  },
  "google:drive": {
    id: "google:drive",
    provider: "google",
    ownerPlugin: "google",
    key: "drive",
    label: "Drive",
    scopes: ["drive.read"],
    defaultWhere: ["dm", "group", "channel"],
    defaultMinRole: "member",
  },
};

function idToken(claims: object): string {
  return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
}

function tokenResponse(overrides: Partial<TokenResponse> = {}): TokenResponse {
  return {
    access_token: "access-1",
    refresh_token: "refresh-1",
    expires_in: 3600,
    scope: "openid email docs.read",
    id_token: idToken({ email: "u1@example.com", hd: "example.com" }),
    ...overrides,
  };
}

function existingGrant(overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
  return {
    userId: "U1",
    provider: "google",
    account: "u1@example.com",
    scopes: ["openid", "email", "docs.read"],
    features: ["google:docs"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-10-01T00:00:00.000Z",
    secret: OLD_SEALED,
    ...overrides,
  };
}

async function start(featureIds: string[] = ["google:docs"], userId = "U1") {
  const { url } = await startConnect(userId, "google", featureIds);
  const parsed = new URL(url);
  return { url: parsed, state: parsed.searchParams.get("state") ?? "" };
}

function redirect(state: string, code = "code-1"): string {
  return `http://127.0.0.1/?state=${state}&code=${code}&scope=openid`;
}

describe("oauth", () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(START);
    resetPendingConnectsForTesting();
    fetchMock = vi.fn<typeof fetch>();
    vi.mocked(getProvider).mockReturnValue(PROVIDER);
    vi.mocked(getFeature).mockImplementation((id) => FEATURES[id]);
    vi.mocked(connectionKey).mockReturnValue(AAD);
    vi.mocked(getConnection).mockResolvedValue(null);
    vi.mocked(upsertConnection).mockResolvedValue(true);
    vi.mocked(deleteConnection).mockResolvedValue(true);
    vi.mocked(readSecretsKey).mockReturnValue(KEY);
    vi.mocked(encryptSecret).mockReturnValue(SEALED);
    vi.mocked(decryptSecret).mockReturnValue("old-refresh");
    vi.mocked(clientCredentials).mockReturnValue({ clientId: "cid", clientSecret: "csecret" });
    vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse());
    vi.mocked(checkIdTokenAccount).mockReturnValue("u1@example.com");
    vi.mocked(getConfig).mockReturnValue(stub<Config>({}));
    vi.mocked(registerRelayState).mockResolvedValue(undefined);
    vi.mocked(discoverFeatureChildren).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("startConnect", () => {
    it("builds the consent URL with PKCE, state, scopes and authorize params", async () => {
      const { url, state } = await start();
      expect(`${url.origin}${url.pathname}`).toBe("https://accounts.example.com/auth");
      const params = url.searchParams;
      expect(params.get("response_type")).toBe("code");
      expect(params.get("client_id")).toBe("cid");
      expect(params.get("redirect_uri")).toBe("http://127.0.0.1");
      expect(params.get("scope")).toBe("openid email docs.read");
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(params.get("code_challenge_method")).toBe("S256");
      expect(params.get("access_type")).toBe("offline");

      await completeConnect("U1", redirect(state), { fetch: fetchMock });
      const exchange = vi.mocked(postTokenEndpoint).mock.calls[0]?.[1];
      const verifier = exchange?.get("code_verifier") ?? "";
      expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(params.get("code_challenge")).toBe(
        createHash("sha256").update(verifier).digest("base64url"),
      );
    });

    it("requests only the base scopes and the selected features' scopes", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      const { url } = await start(["google:drive"]);
      const scope = url.searchParams.get("scope");
      expect(scope).toBe("openid email drive.read");
      expect(scope?.split(" ")).not.toContain("docs.read");
    });

    it("dedupes the requested scopes", async () => {
      const { url } = await start(["google:drive", "google:docs", "google:drive"]);
      expect(url.searchParams.get("scope")).toBe("openid email drive.read docs.read");
    });

    it("replaces the user's earlier state for the provider, leaving other users' states", async () => {
      const first = await start(["google:docs"]);
      const other = await start(["google:docs"], "U2");
      const latest = await start(["google:drive"]);
      await expect(
        completeConnect("U1", redirect(first.state), { fetch: fetchMock }),
      ).resolves.toEqual({ ok: false, reason: "unknown_state" });
      await expect(
        completeConnect("U2", redirect(other.state), { fetch: fetchMock }),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        completeConnect("U1", redirect(latest.state), { fetch: fetchMock }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("sends the provider's redirect path in the consent link and the code exchange", async () => {
      vi.mocked(getProvider).mockReturnValue(CALLBACK_PROVIDER);
      const { url, state } = await start();
      expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1/callback");
      await completeConnect("U1", `http://127.0.0.1/callback?state=${state}&code=c`, {
        fetch: fetchMock,
      });
      const exchange = vi.mocked(postTokenEndpoint).mock.calls[0]?.[1];
      expect(exchange?.get("redirect_uri")).toBe("http://127.0.0.1/callback");
    });

    it("completes a pasted redirect without the provider's redirect path", async () => {
      vi.mocked(getProvider).mockReturnValue(CALLBACK_PROVIDER);
      const { state } = await start();
      await expect(
        completeConnect("U1", redirect(state), { fetch: fetchMock }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("keeps the earlier state when the client credentials are missing", async () => {
      const first = await start();
      vi.mocked(clientCredentials).mockImplementationOnce(() => {
        throw new Error("missing client id");
      });
      await expect(startConnect("U1", "google", ["google:docs"])).rejects.toThrow(
        /missing client id/,
      );
      await expect(
        completeConnect("U1", redirect(first.state), { fetch: fetchMock }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("refuses an unknown feature", async () => {
      await expect(startConnect("U1", "google", ["google:mail"])).rejects.toThrow(/google:mail/);
    });
  });

  describe("redirectUri", () => {
    it("is the bare loopback origin without a redirect path", () => {
      expect(redirectUri(PROVIDER.spec)).toBe("http://127.0.0.1");
    });

    it("appends the provider's redirect path", () => {
      expect(redirectUri(CALLBACK_PROVIDER.spec)).toBe("http://127.0.0.1/callback");
    });
  });

  describe("matchesRedirectUri", () => {
    it("accepts the loopback origin on any path, bare or in Slack markup", () => {
      expect(matchesRedirectUri("http://127.0.0.1/?code=c&state=s", PROVIDER.spec)).toBe(true);
      expect(
        matchesRedirectUri("<http://127.0.0.1/callback?code=c&state=s|x>", CALLBACK_PROVIDER.spec),
      ).toBe(true);
      expect(matchesRedirectUri("http://127.0.0.1/other?code=c", CALLBACK_PROVIDER.spec)).toBe(
        true,
      );
    });

    it("refuses another origin or non-URL text", () => {
      expect(matchesRedirectUri("https://evil.example.com/?code=c", PROVIDER.spec)).toBe(false);
      expect(matchesRedirectUri("http://127.0.0.1:8080/?code=c", PROVIDER.spec)).toBe(false);
      expect(matchesRedirectUri("not a url", PROVIDER.spec)).toBe(false);
    });
  });

  describe("parseRedirect", () => {
    it("reads code and state from a redirect with a path", () => {
      expect(parseRedirect("http://127.0.0.1/callback?code=c&state=s")).toEqual({
        code: "c",
        state: "s",
      });
    });
  });

  describe("completeConnect", () => {
    it("refuses text without code or state and keeps the pending state", async () => {
      const { state } = await start();
      await expect(
        completeConnect("U1", `http://127.0.0.1/?state=${state}`, { fetch: fetchMock }),
      ).resolves.toEqual({ ok: false, reason: "not_redirect" });
      await expect(completeConnect("U1", "not a url", { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "not_redirect",
      });
      await expect(
        completeConnect("U1", redirect(state), { fetch: fetchMock }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("refuses an unknown state", async () => {
      await expect(completeConnect("U1", redirect("nope"), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "unknown_state",
      });
    });

    it("refuses a replayed state", async () => {
      const { state } = await start();
      await completeConnect("U1", redirect(state), { fetch: fetchMock });
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "unknown_state",
      });
    });

    it("refuses a state older than 10 minutes and drops it", async () => {
      const { state } = await start();
      vi.advanceTimersByTime(10 * 60_000 + 1);
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "expired_state",
      });
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "unknown_state",
      });
      expect(postTokenEndpoint).not.toHaveBeenCalled();
    });

    it("refuses another user's paste and keeps the state for its owner", async () => {
      const { state } = await start();
      await expect(completeConnect("U2", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "wrong_user",
      });
      expect(postTokenEndpoint).not.toHaveBeenCalled();
      await expect(
        completeConnect("U1", redirect(state), { fetch: fetchMock }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("refuses a redirect on another origin without calling the token endpoint", async () => {
      const { state } = await start();
      await expect(
        completeConnect("U1", `https://evil.example.com/?state=${state}&code=c`, {
          fetch: fetchMock,
        }),
      ).resolves.toEqual({ ok: false, reason: "not_redirect" });
      expect(postTokenEndpoint).not.toHaveBeenCalled();
    });

    it("refuses without a secrets key", async () => {
      const { state } = await start();
      vi.mocked(readSecretsKey).mockReturnValue(null);
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "no_key",
      });
      expect(upsertConnection).not.toHaveBeenCalled();
    });

    it("returns exchange_failed when the token endpoint rejects the code", async () => {
      const { state } = await start();
      vi.mocked(postTokenEndpoint).mockRejectedValue(
        new TokenEndpointError("refused", "invalid_grant", 400),
      );
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "exchange_failed",
      });
      expect(upsertConnection).not.toHaveBeenCalled();
    });

    it("revokes the token and refuses when an account check fails", async () => {
      const { state } = await start();
      const response = tokenResponse({ id_token: idToken({ email: "me@gmail.com" }) });
      vi.mocked(postTokenEndpoint).mockResolvedValue(response);
      vi.mocked(checkIdTokenAccount).mockReturnValue(null);
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "account_check_failed",
      });
      expect(checkIdTokenAccount).toHaveBeenCalledWith(
        PROVIDER.spec,
        "cid",
        response.id_token,
        START.getTime(),
      );
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(url).toBe("https://oauth.example.com/revoke");
      expect(new URLSearchParams(String(init?.body)).get("token")).toBe("refresh-1");
      expect(setClientCredentials).toHaveBeenCalledWith(expect.any(URLSearchParams), "google");
      expect(vi.mocked(setClientCredentials).mock.calls[0]?.[0].get("token")).toBe("refresh-1");
      expect(upsertConnection).not.toHaveBeenCalled();
    });

    it("refuses when the response has no id token", async () => {
      const { state } = await start();
      vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse({ id_token: undefined }));
      vi.mocked(checkIdTokenAccount).mockReturnValue(null);
      fetchMock.mockRejectedValue(new Error("network down"));
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "account_check_failed",
      });
    });

    it("connects a provider without an account check and stores no account", async () => {
      vi.mocked(getProvider).mockReturnValue(PUBLIC_PROVIDER);
      vi.mocked(clientCredentials).mockReturnValue({ clientId: "cid" });
      vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse({ id_token: undefined }));
      vi.mocked(checkIdTokenAccount).mockReturnValue(undefined);
      const { state } = await start();
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result).toMatchObject({ ok: true });
      const stored = vi.mocked(upsertConnection).mock.calls[0]?.[0];
      expect(stored).toMatchObject({ userId: "U1", provider: "google", status: "active" });
      expect(stored).not.toHaveProperty("account");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("revokes and refuses when a provider declaring an account check returns no id token", async () => {
      const { state } = await start();
      vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse({ id_token: undefined }));
      vi.mocked(checkIdTokenAccount).mockReturnValue(null);
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "account_check_failed",
      });
      expect(fetchMock.mock.calls[0]?.[0]).toBe("https://oauth.example.com/revoke");
      expect(setClientCredentials).toHaveBeenCalledWith(expect.any(URLSearchParams), "google");
      expect(vi.mocked(setClientCredentials).mock.calls[0]?.[0].get("token")).toBe("refresh-1");
      expect(upsertConnection).not.toHaveBeenCalled();
    });

    it("exchanges the code and stores an active grant", async () => {
      const { state } = await start();
      const result = await completeConnect(
        "U1",
        `<${redirect(state, "the-code")}|http://127.0.0.1/?state=…>`,
        { fetch: fetchMock },
      );
      const expected: ConnectionGrant = {
        userId: "U1",
        provider: "google",
        account: "u1@example.com",
        scopes: ["openid", "email", "docs.read"],
        features: ["google:docs"],
        status: "active",
        connectedAt: START.toISOString(),
        secret: SEALED,
      };
      expect(result).toEqual({ ok: true, grant: expected });
      expect(upsertConnection).toHaveBeenCalledWith(expected);
      expect(vi.mocked(upsertConnection).mock.calls[0]?.[0]).not.toHaveProperty("contexts");
      expect(connectionKey).toHaveBeenCalledWith("U1", "google");
      expect(encryptSecret).toHaveBeenCalledWith("refresh-1", KEY, AAD);

      const [provider, params, deps] = vi.mocked(postTokenEndpoint).mock.calls[0] ?? [];
      expect(provider).toBe("google");
      expect(params?.get("grant_type")).toBe("authorization_code");
      expect(params?.get("code")).toBe("the-code");
      expect(params?.get("redirect_uri")).toBe("http://127.0.0.1");
      expect(deps).toEqual({ fetch: fetchMock });
      expect(forgetConnectionTokens).toHaveBeenCalledWith("U1", "google");
    });

    it("drops a feature whose scope was declined", async () => {
      const { state } = await start(["google:docs", "google:drive"]);
      vi.mocked(postTokenEndpoint).mockResolvedValue(
        tokenResponse({ scope: "openid email drive.read" }),
      );
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result).toMatchObject({
        ok: true,
        grant: { features: ["google:drive"], scopes: ["openid", "email", "drive.read"] },
      });
    });

    it("falls back to the requested scopes when the response names none", async () => {
      const { state } = await start();
      vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse({ scope: undefined }));
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result).toMatchObject({
        ok: true,
        grant: { features: ["google:docs"], scopes: ["openid", "email", "docs.read"] },
      });
    });

    it("adds a feature when the selection keeps the existing one", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      const { state } = await start(["google:docs", "google:drive"]);
      vi.mocked(postTokenEndpoint).mockResolvedValue(
        tokenResponse({ scope: "openid email docs.read drive.read" }),
      );
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result).toMatchObject({
        ok: true,
        grant: {
          features: ["google:docs", "google:drive"],
          scopes: ["openid", "email", "docs.read", "drive.read"],
          secret: SEALED,
        },
      });
    });

    it("replaces the existing features with the selection", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      const { state } = await start(["google:drive"]);
      vi.mocked(postTokenEndpoint).mockResolvedValue(
        tokenResponse({ scope: "openid email drive.read" }),
      );
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result).toMatchObject({ ok: true, grant: { features: ["google:drive"] } });
    });

    it("keeps only the selected features whose scopes were granted", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      const { state } = await start(["google:docs", "google:drive"]);
      vi.mocked(postTokenEndpoint).mockResolvedValue(
        tokenResponse({ scope: "openid email docs.read" }),
      );
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result).toMatchObject({ ok: true, grant: { features: ["google:docs"] } });
    });

    it("returns exchange_failed on a first connect without a refresh token", async () => {
      const { state } = await start();
      vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse({ refresh_token: undefined }));
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "exchange_failed",
      });
      expect(upsertConnection).not.toHaveBeenCalled();
    });

    it("keeps the existing sealed secret when no refresh token is returned", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      const { state } = await start(["google:docs"]);
      vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse({ refresh_token: undefined }));
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result).toMatchObject({ ok: true, grant: { secret: OLD_SEALED } });
      expect(encryptSecret).not.toHaveBeenCalled();
    });

    it("refuses another account without a refresh token and revokes its access token", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      const { state } = await start(["google:docs"]);
      vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse({ refresh_token: undefined }));
      vi.mocked(checkIdTokenAccount).mockReturnValue("u2@example.com");
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "account_changed",
      });
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(url).toBe("https://oauth.example.com/revoke");
      expect(new URLSearchParams(String(init?.body)).get("token")).toBe("access-1");
      expect(upsertConnection).not.toHaveBeenCalled();
    });

    it("starts children discovery with the stored grant and the access token", async () => {
      const { state } = await start();
      const result = await completeConnect("U1", redirect(state), { fetch: fetchMock });
      expect(result.ok).toBe(true);
      const grant = vi.mocked(upsertConnection).mock.calls[0]?.[0];
      expect(discoverFeatureChildren).toHaveBeenCalledTimes(1);
      expect(discoverFeatureChildren).toHaveBeenCalledWith("google", grant, "access-1");
    });

    it("does not start children discovery when the connect fails", async () => {
      const { state } = await start();
      vi.mocked(postTokenEndpoint).mockRejectedValue(
        new TokenEndpointError("refused", "invalid_grant", 400),
      );
      await expect(completeConnect("U1", redirect(state), { fetch: fetchMock })).resolves.toEqual({
        ok: false,
        reason: "exchange_failed",
      });
      expect(discoverFeatureChildren).not.toHaveBeenCalled();
    });

    it("still connects when children discovery rejects", async () => {
      vi.mocked(discoverFeatureChildren).mockRejectedValue(new Error("discovery down"));
      const { state } = await start();
      await expect(
        completeConnect("U1", redirect(state), { fetch: fetchMock }),
      ).resolves.toMatchObject({ ok: true });
      expect(discoverFeatureChildren).toHaveBeenCalledTimes(1);
    });
  });

  describe("relay", () => {
    const RELAY: OAuthRelayConfig = { url: "https://relay.example.com", providers: ["google"] };
    let listener: ReturnType<typeof vi.fn<(completion: RelayCompletion) => void>>;

    function sha256(state: string): string {
      return createHash("sha256").update(state).digest("hex");
    }

    beforeEach(() => {
      vi.mocked(getConfig).mockReturnValue(stub<Config>({ connections: { relay: RELAY } }));
      listener = vi.fn<(completion: RelayCompletion) => void>();
      setRelayCompletionListener(listener);
    });

    it("sends the relay callback and registers the state hash", async () => {
      const result = await startConnect("U1", "google", ["google:docs"]);
      const url = new URL(result.url);
      const state = url.searchParams.get("state") ?? "";
      expect(url.searchParams.get("redirect_uri")).toBe("https://relay.example.com/callback");
      expect(result.relay).toBe("registered");
      expect(registerRelayState).toHaveBeenCalledWith(RELAY, sha256(state), expect.anything());
      expect(relayPoller.ensureRunning).toHaveBeenCalledTimes(1);
      expect(pendingRelayHashes()).toEqual([sha256(state)]);
    });

    it("keeps the loopback for a provider the relay does not list", async () => {
      vi.mocked(getConfig).mockReturnValue(
        stub<Config>({ connections: { relay: { ...RELAY, providers: ["github"] } } }),
      );
      const result = await startConnect("U1", "google", ["google:docs"]);
      expect(new URL(result.url).searchParams.get("redirect_uri")).toBe("http://127.0.0.1");
      expect(result.relay).toBe("none");
      expect(registerRelayState).not.toHaveBeenCalled();
      expect(relayPoller.ensureRunning).not.toHaveBeenCalled();
    });

    it("still returns the link when the registration fails", async () => {
      vi.mocked(registerRelayState).mockRejectedValue(new Error("relay down"));
      const result = await startConnect("U1", "google", ["google:docs"]);
      expect(result.relay).toBe("unavailable");
      expect(new URL(result.url).searchParams.get("redirect_uri")).toBe(
        "https://relay.example.com/callback",
      );
      expect(pendingRelayHashes()).toEqual([]);
      expect(relayPoller.ensureRunning).not.toHaveBeenCalled();
    });

    it("completes a pasted relay URL", async () => {
      const { state } = await start();
      await expect(
        completeConnect("U1", `https://relay.example.com/callback?state=${state}&code=c`, {
          fetch: fetchMock,
        }),
      ).resolves.toMatchObject({ ok: true });
    });

    it("exchanges a claimed code with the relay redirect and the verifier", async () => {
      const { url, state } = await start();
      await completeClaimed({ hash: sha256(state), code: "the-code" }, { fetch: fetchMock });
      const params = vi.mocked(postTokenEndpoint).mock.calls[0]?.[1];
      expect(params?.get("code")).toBe("the-code");
      expect(params?.get("redirect_uri")).toBe("https://relay.example.com/callback");
      expect(url.searchParams.get("code_challenge")).toBe(
        createHash("sha256")
          .update(params?.get("code_verifier") ?? "")
          .digest("base64url"),
      );
      expect(listener).toHaveBeenCalledWith({
        userId: "U1",
        providerKey: "google",
        featureIds: ["google:docs"],
        result: expect.objectContaining({ ok: true }),
      });
    });

    it("starts children discovery after a claimed connect", async () => {
      const { state } = await start();
      await completeClaimed({ hash: sha256(state), code: "the-code" }, { fetch: fetchMock });
      const grant = vi.mocked(upsertConnection).mock.calls[0]?.[0];
      expect(discoverFeatureChildren).toHaveBeenCalledTimes(1);
      expect(discoverFeatureChildren).toHaveBeenCalledWith("google", grant, "access-1");
    });

    it("reports a provider error and consumes the state", async () => {
      const { state } = await start();
      await completeClaimed({ hash: sha256(state), error: "access_denied" }, { fetch: fetchMock });
      expect(postTokenEndpoint).not.toHaveBeenCalled();
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ result: { ok: false, reason: "provider_error" } }),
      );
      await expect(
        completeConnect("U1", `https://relay.example.com/callback?state=${state}&code=c`, {
          fetch: fetchMock,
        }),
      ).resolves.toEqual({ ok: false, reason: "unknown_state" });
    });

    it("ignores an unknown hash", async () => {
      await start();
      await completeClaimed({ hash: "f".repeat(64), code: "c" }, { fetch: fetchMock });
      expect(postTokenEndpoint).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
    });

    it("ignores a claim after the redirect was pasted", async () => {
      const { state } = await start();
      await completeConnect("U1", `https://relay.example.com/callback?state=${state}&code=c`, {
        fetch: fetchMock,
      });
      vi.mocked(postTokenEndpoint).mockClear();
      await completeClaimed({ hash: sha256(state), code: "c" }, { fetch: fetchMock });
      expect(postTokenEndpoint).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
    });

    it("reports an expired state", async () => {
      const { state } = await start();
      vi.advanceTimersByTime(10 * 60_000 + 1);
      expect(pendingRelayHashes()).toEqual([]);
      await completeClaimed({ hash: sha256(state), code: "c" }, { fetch: fetchMock });
      expect(postTokenEndpoint).not.toHaveBeenCalled();
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ result: { ok: false, reason: "expired_state" } }),
      );
    });

    it("reports exchange_failed when the exchange throws", async () => {
      const { state } = await start();
      vi.mocked(upsertConnection).mockResolvedValue(false);
      await completeClaimed({ hash: sha256(state), code: "c" }, { fetch: fetchMock });
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ result: { ok: false, reason: "exchange_failed" } }),
      );
    });
  });

  describe("revokeConnection", () => {
    it("posts the decrypted refresh token to the revoke endpoint, then deletes", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
      await revokeConnection("U1", "google", { fetch: fetchMock });
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(url).toBe("https://oauth.example.com/revoke");
      expect(new URLSearchParams(String(init?.body)).get("token")).toBe("old-refresh");
      expect(setClientCredentials).toHaveBeenCalledWith(expect.any(URLSearchParams), "google");
      expect(vi.mocked(setClientCredentials).mock.calls[0]?.[0].get("token")).toBe("old-refresh");
      expect(connectionKey).toHaveBeenCalledWith("U1", "google");
      expect(decryptSecret).toHaveBeenCalledWith(OLD_SEALED, KEY, AAD);
      expect(deleteConnection).toHaveBeenCalledWith("U1", "google");
      expect(forgetConnectionTokens).toHaveBeenCalledWith("U1", "google");
    });

    it("still deletes when the revoke call fails", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      fetchMock.mockRejectedValue(new Error("timeout"));
      await expect(revokeConnection("U1", "google", { fetch: fetchMock })).resolves.toBeUndefined();
      expect(deleteConnection).toHaveBeenCalledWith("U1", "google");
      expect(forgetConnectionTokens).toHaveBeenCalledWith("U1", "google");
    });

    it("still deletes when the revoke endpoint returns an error status", async () => {
      vi.mocked(getConnection).mockResolvedValue(existingGrant());
      fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
      await revokeConnection("U1", "google", { fetch: fetchMock });
      expect(deleteConnection).toHaveBeenCalledWith("U1", "google");
    });
  });
});
