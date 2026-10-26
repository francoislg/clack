import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { registerSecret } from "../secretRedaction.js";
import { decryptSecret, encryptSecret, type SealedSecret } from "./crypto.js";
import { checkIdTokenAccount } from "./idToken.js";
import { getProvider, type RegisteredProvider } from "./registry.js";
import { readSecretsKey } from "./secretsKey.js";
import {
  getConnection,
  markConnectionExpired,
  updateConnectionSecret,
  type ConnectionGrant,
} from "./store.js";
import {
  clientCredentials,
  postTokenEndpoint,
  TokenEndpointError,
  type TokenResponse,
} from "./tokenEndpoint.js";
import {
  forgetAccessToken,
  forgetConnectionTokens,
  getAccessToken,
  resetTokenCacheForTesting,
} from "./tokens.js";

vi.mock("./store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store.js")>()),
  getConnection: vi.fn(),
  markConnectionExpired: vi.fn(),
  updateConnectionSecret: vi.fn(),
}));
vi.mock("./crypto.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./crypto.js")>()),
  decryptSecret: vi.fn(),
  encryptSecret: vi.fn(),
}));
vi.mock("./secretsKey.js", () => ({ readSecretsKey: vi.fn() }));
vi.mock("./tokenEndpoint.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tokenEndpoint.js")>()),
  postTokenEndpoint: vi.fn(),
  clientCredentials: vi.fn(),
}));
vi.mock("./registry.js", () => ({ getProvider: vi.fn() }));
vi.mock("./idToken.js", () => ({ checkIdTokenAccount: vi.fn() }));
vi.mock("../secretRedaction.js", () => ({ registerSecret: vi.fn() }));

const KEY = Buffer.alloc(32, 1);
const START = new Date("2026-10-21T12:00:00.000Z");
const HOUR_MS = 3600 * 1000;

function grant(overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
  return {
    userId: "U1",
    provider: "google",
    account: "u1@example.com",
    scopes: ["openid"],
    features: ["google:docs"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-10-01T00:00:00.000Z",
    secret: { iv: "aXY=", ciphertext: "Y3Q=", tag: "dGFn" },
    ...overrides,
  };
}

const PROVIDER: RegisteredProvider = {
  ownerPlugin: "google",
  spec: {
    key: "google",
    label: "Google",
    authorizeUrl: "https://accounts.example.com/auth",
    tokenUrl: "https://oauth.example.com/token",
    clientIdKey: "CLIENT_ID",
    baseScopes: ["openid", "email"],
    account: {
      issuers: ["https://accounts.example.com"],
      emailClaim: "email",
      require: [{ claim: "hd", equals: "example.com" }],
    },
    apiHosts: ["api.example.com"],
  },
};

function tokenResponse(accessToken: string, expiresIn = 3600): TokenResponse {
  return { access_token: accessToken, expires_in: expiresIn };
}

describe("getAccessToken", () => {
  const deps = { fetch: vi.fn<typeof fetch>() };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(START);
    resetTokenCacheForTesting();
    vi.mocked(getConnection).mockResolvedValue(grant());
    vi.mocked(readSecretsKey).mockReturnValue(KEY);
    vi.mocked(decryptSecret).mockReturnValue("refresh-1");
    vi.mocked(markConnectionExpired).mockResolvedValue(true);
    vi.mocked(clientCredentials).mockReturnValue({ clientId: "cid" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes with the decrypted refresh token and registers both tokens", async () => {
    vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse("access-1"));
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-1",
      expiresAt: START.getTime() + HOUR_MS,
    });
    const [provider, params, passedDeps] = vi.mocked(postTokenEndpoint).mock.calls[0] ?? [];
    expect(provider).toBe("google");
    expect(Object.fromEntries(params ?? [])).toEqual({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
    });
    expect(passedDeps).toBe(deps);
    expect(decryptSecret).toHaveBeenCalledWith(grant().secret, KEY, "U1|google");
    expect(registerSecret).toHaveBeenCalledWith("refresh-1");
    expect(registerSecret).toHaveBeenCalledWith("access-1");
    expect(updateConnectionSecret).not.toHaveBeenCalled();
  });

  it("seals and stores a rotated refresh token", async () => {
    const sealed: SealedSecret = { iv: "bmV3", ciphertext: "bmV3", tag: "bmV3" };
    vi.mocked(encryptSecret).mockReturnValue(sealed);
    vi.mocked(updateConnectionSecret).mockResolvedValue(true);
    vi.mocked(postTokenEndpoint).mockResolvedValue({
      ...tokenResponse("access-1"),
      refresh_token: "refresh-2",
    });
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-1",
      expiresAt: START.getTime() + HOUR_MS,
    });
    expect(encryptSecret).toHaveBeenCalledWith("refresh-2", KEY, "U1|google");
    expect(updateConnectionSecret).toHaveBeenCalledWith("U1", "google", sealed);
    expect(registerSecret).toHaveBeenCalledWith("refresh-2");
  });

  it("still returns the access token when storing the rotated refresh token fails", async () => {
    vi.mocked(encryptSecret).mockReturnValue({ iv: "bmV3", ciphertext: "bmV3", tag: "bmV3" });
    vi.mocked(updateConnectionSecret).mockRejectedValue(new Error("disk full"));
    vi.mocked(postTokenEndpoint).mockResolvedValue({
      ...tokenResponse("access-1"),
      refresh_token: "refresh-2",
    });
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-1",
      expiresAt: START.getTime() + HOUR_MS,
    });
  });

  it("reuses the cached token until 60 s before expiry", async () => {
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce(tokenResponse("access-1"));
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce(tokenResponse("access-2"));
    await getAccessToken("U1", "google", deps);

    vi.advanceTimersByTime((3600 - 61) * 1000);
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-1",
      expiresAt: START.getTime() + HOUR_MS,
    });
    expect(postTokenEndpoint).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-2",
      expiresAt: START.getTime() + (3600 - 60) * 1000 + HOUR_MS,
    });
    expect(postTokenEndpoint).toHaveBeenCalledTimes(2);
  });

  it("sends one refresh request for concurrent callers", async () => {
    let resolve: (value: TokenResponse) => void = () => {};
    vi.mocked(postTokenEndpoint).mockReturnValue(
      new Promise<TokenResponse>((r) => {
        resolve = r;
      }),
    );
    const first = getAccessToken("U1", "google", deps);
    const second = getAccessToken("U1", "google", deps);
    resolve(tokenResponse("access-1"));
    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: true, token: "access-1", expiresAt: START.getTime() + HOUR_MS },
      { ok: true, token: "access-1", expiresAt: START.getTime() + HOUR_MS },
    ]);
    expect(postTokenEndpoint).toHaveBeenCalledTimes(1);
  });

  it("marks the connection expired on invalid_grant", async () => {
    vi.mocked(postTokenEndpoint).mockRejectedValue(
      new TokenEndpointError("refused", "invalid_grant", 400),
    );
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect(markConnectionExpired).toHaveBeenCalledWith("U1", "google");
  });

  it.each([
    ["a 503", new TokenEndpointError("down", "server_error", 503)],
    ["a timeout", new TokenEndpointError("could not be reached: The operation timed out", null, 0)],
    ["a network failure", new TokenEndpointError("could not be reached: fetch failed", null, 0)],
  ])("rethrows %s without expiring", async (_label, failure) => {
    vi.mocked(postTokenEndpoint).mockRejectedValue(failure);
    await expect(getAccessToken("U1", "google", deps)).rejects.toBe(failure);
    expect(markConnectionExpired).not.toHaveBeenCalled();
  });

  function refreshTokensSent(): (string | null)[] {
    return vi
      .mocked(postTokenEndpoint)
      .mock.calls.map(([, params]) => new URLSearchParams(params).get("refresh_token"));
  }

  function rotateOnce(): void {
    vi.mocked(encryptSecret).mockReturnValue({ iv: "bmV3", ciphertext: "bmV3", tag: "bmV3" });
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce({
      ...tokenResponse("access-1"),
      refresh_token: "refresh-2",
    });
    vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse("access-2"));
  }

  it("refreshes with the rotated token and logs an error when storing it failed", async () => {
    const error = vi.spyOn(logger, "error").mockReturnValue(false);
    vi.mocked(updateConnectionSecret).mockResolvedValue(false);
    rotateOnce();
    await getAccessToken("U1", "google", deps);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("rotated google refresh token"));

    vi.advanceTimersByTime(3600 * 1000);
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-2",
      expiresAt: START.getTime() + 2 * HOUR_MS,
    });
    expect(refreshTokensSent()).toEqual(["refresh-1", "refresh-2"]);
  });

  it("logs an error when storing the rotated token throws", async () => {
    const error = vi.spyOn(logger, "error").mockReturnValue(false);
    vi.mocked(updateConnectionSecret).mockRejectedValue(new Error("disk full"));
    rotateOnce();
    await getAccessToken("U1", "google", deps);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("disk full"));

    vi.advanceTimersByTime(3600 * 1000);
    await getAccessToken("U1", "google", deps);
    expect(refreshTokensSent()).toEqual(["refresh-1", "refresh-2"]);
  });

  it("refreshes with the rotated token after storing it", async () => {
    vi.mocked(updateConnectionSecret).mockResolvedValue(true);
    rotateOnce();
    await getAccessToken("U1", "google", deps);

    vi.advanceTimersByTime(3600 * 1000);
    await getAccessToken("U1", "google", deps);
    expect(refreshTokensSent()).toEqual(["refresh-1", "refresh-2"]);
  });

  it("uses the stored secret again after forgetConnectionTokens", async () => {
    vi.mocked(updateConnectionSecret).mockResolvedValue(false);
    vi.spyOn(logger, "error").mockReturnValue(false);
    rotateOnce();
    await getAccessToken("U1", "google", deps);

    forgetConnectionTokens("U1", "google");
    vi.mocked(decryptSecret).mockReturnValue("refresh-3");
    await getAccessToken("U1", "google", deps);
    expect(refreshTokensSent()).toEqual(["refresh-1", "refresh-3"]);
  });

  it("keeps the rotated token after forgetAccessToken when storing it failed", async () => {
    vi.mocked(updateConnectionSecret).mockResolvedValue(false);
    vi.spyOn(logger, "error").mockReturnValue(false);
    rotateOnce();
    await getAccessToken("U1", "google", deps);

    forgetAccessToken("U1", "google");
    vi.mocked(decryptSecret).mockReturnValue("refresh-3");
    await getAccessToken("U1", "google", deps);
    expect(refreshTokensSent()).toEqual(["refresh-1", "refresh-2"]);
  });

  it("drops the rotated token on invalid_grant", async () => {
    vi.mocked(updateConnectionSecret).mockResolvedValue(true);
    rotateOnce();
    await getAccessToken("U1", "google", deps);

    vi.advanceTimersByTime(3600 * 1000);
    vi.mocked(postTokenEndpoint).mockRejectedValueOnce(
      new TokenEndpointError("refused", "invalid_grant", 400),
    );
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect(markConnectionExpired).toHaveBeenCalledWith("U1", "google");

    vi.mocked(decryptSecret).mockReturnValue("refresh-3");
    await getAccessToken("U1", "google", deps);
    expect(refreshTokensSent()).toEqual(["refresh-1", "refresh-2", "refresh-3"]);
  });

  it("marks the connection expired when the refresh token does not decrypt", async () => {
    vi.mocked(decryptSecret).mockImplementation(() => {
      throw new Error("Unsupported state or unable to authenticate data");
    });
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect(markConnectionExpired).toHaveBeenCalledWith("U1", "google");
    expect(postTokenEndpoint).not.toHaveBeenCalled();
  });

  it("returns expired without marking the grant when the secrets key is missing", async () => {
    vi.mocked(readSecretsKey).mockReturnValue(null);
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect(markConnectionExpired).not.toHaveBeenCalled();
    expect(postTokenEndpoint).not.toHaveBeenCalled();
  });

  it("returns no_grant without a connection", async () => {
    vi.mocked(getConnection).mockResolvedValue(null);
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "no_grant",
    });
  });

  it("returns expired for an already expired grant without a request", async () => {
    vi.mocked(getConnection).mockResolvedValue(grant({ status: "expired" }));
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect(postTokenEndpoint).not.toHaveBeenCalled();
  });

  it("refreshes again after forgetAccessToken", async () => {
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce(tokenResponse("access-1"));
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce(tokenResponse("access-2"));
    await getAccessToken("U1", "google", deps);
    forgetAccessToken("U1", "google");
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-2",
      expiresAt: START.getTime() + HOUR_MS,
    });
  });

  it("returns expiresAt as now + expires_in after a refresh", async () => {
    vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse("access-1", 1800));
    const result = await getAccessToken("U1", "google", deps);
    expect(result).toEqual({
      ok: true,
      token: "access-1",
      expiresAt: START.getTime() + 1800 * 1000,
    });
  });

  it("returns the cached token's expiresAt on a cache hit", async () => {
    vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse("access-1", 1800));
    await getAccessToken("U1", "google", deps);

    vi.advanceTimersByTime(600 * 1000);
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-1",
      expiresAt: START.getTime() + 1800 * 1000,
    });
    expect(postTokenEndpoint).toHaveBeenCalledTimes(1);
  });

  it("caches nothing when the connection is removed during the refresh", async () => {
    vi.mocked(getConnection).mockResolvedValueOnce(grant()).mockResolvedValueOnce(null);
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce(tokenResponse("access-1"));
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce(tokenResponse("access-2"));
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "no_grant",
    });
    await expect(getAccessToken("U1", "google", deps)).resolves.toMatchObject({
      ok: true,
      token: "access-2",
    });
    expect(postTokenEndpoint).toHaveBeenCalledTimes(2);
  });

  it("discards the result, rotated token included, when the connection is replaced during the refresh", async () => {
    vi.mocked(getConnection)
      .mockResolvedValueOnce(grant())
      .mockResolvedValue(grant({ connectedAt: "2026-10-21T11:59:00.000Z" }));
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce({
      ...tokenResponse("access-1"),
      refresh_token: "refresh-2",
    });
    vi.mocked(postTokenEndpoint).mockResolvedValue(tokenResponse("access-2"));
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "no_grant",
    });
    expect(updateConnectionSecret).not.toHaveBeenCalled();
    await expect(getAccessToken("U1", "google", deps)).resolves.toMatchObject({
      ok: true,
      token: "access-2",
    });
    expect(refreshTokensSent()).toEqual(["refresh-1", "refresh-1"]);
  });

  it("does not expire a new connection when the old refresh token is refused", async () => {
    vi.mocked(getConnection)
      .mockResolvedValueOnce(grant())
      .mockResolvedValue(grant({ connectedAt: "2026-10-21T11:59:00.000Z" }));
    vi.mocked(postTokenEndpoint).mockRejectedValue(
      new TokenEndpointError("refused", "invalid_grant", 400),
    );
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "no_grant",
    });
    expect(markConnectionExpired).not.toHaveBeenCalled();
  });

  it("expires the connection when a refresh id token names another account", async () => {
    vi.mocked(getProvider).mockReturnValue(PROVIDER);
    vi.mocked(checkIdTokenAccount).mockReturnValue(null);
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce({
      ...tokenResponse("access-1"),
      id_token: "h.changed-hd.sig",
    });
    vi.mocked(postTokenEndpoint).mockResolvedValueOnce(tokenResponse("access-2"));
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect(checkIdTokenAccount).toHaveBeenCalledWith(
      PROVIDER.spec,
      "cid",
      "h.changed-hd.sig",
      START.getTime(),
    );
    expect(markConnectionExpired).toHaveBeenCalledWith("U1", "google");
    await getAccessToken("U1", "google", deps);
    expect(postTokenEndpoint).toHaveBeenCalledTimes(2);
  });

  it("expires the connection when a refresh id token's account differs from the grant's", async () => {
    vi.mocked(getProvider).mockReturnValue(PROVIDER);
    vi.mocked(checkIdTokenAccount).mockReturnValue("u2@example.com");
    vi.mocked(postTokenEndpoint).mockResolvedValue({
      ...tokenResponse("access-1"),
      id_token: "h.other.sig",
    });
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect(markConnectionExpired).toHaveBeenCalledWith("U1", "google");
  });

  it("keeps the token when a refresh id token names the same account", async () => {
    vi.mocked(getProvider).mockReturnValue(PROVIDER);
    vi.mocked(checkIdTokenAccount).mockReturnValue("u1@example.com");
    vi.mocked(postTokenEndpoint).mockResolvedValue({
      ...tokenResponse("access-1"),
      id_token: "h.same.sig",
    });
    await expect(getAccessToken("U1", "google", deps)).resolves.toEqual({
      ok: true,
      token: "access-1",
      expiresAt: START.getTime() + HOUR_MS,
    });
    expect(markConnectionExpired).not.toHaveBeenCalled();
  });
});
