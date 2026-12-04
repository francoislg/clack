import { describe, it, expect, vi, beforeEach } from "vitest";
import { createOAuthTokenSource, type OAuthTokenSourceOptions } from "./oauthTokens.js";

const options: OAuthTokenSourceOptions = {
  tokenUrl: "https://api.linear.app/oauth/token",
  scope: "read,write",
  clientId: "client-id",
  clientSecret: "client-secret",
};

const DAY_S = 86_400;

function tokenResponse(accessToken: string, expiresIn?: number): Response {
  return new Response(
    JSON.stringify({
      access_token: accessToken,
      token_type: "Bearer",
      ...(expiresIn === undefined ? {} : { expires_in: expiresIn }),
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("createOAuthTokenSource", () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let nowMs: number;
  const now = () => nowMs;

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    nowMs = 1_000_000;
  });

  it("requests a client_credentials token with HTTP Basic auth and the scope", async () => {
    fetchMock.mockResolvedValue(tokenResponse("access-1", 30 * DAY_S));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await expect(source.token()).resolves.toBe("access-1");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(options.tokenUrl);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      authorization: `Basic ${Buffer.from("client-id:client-secret").toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    });
    expect(String(init?.body)).toBe("grant_type=client_credentials&scope=read%2Cwrite");
  });

  it("reuses the cached token until a day before it expires", async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse("access-1", 30 * DAY_S))
      .mockResolvedValueOnce(tokenResponse("access-2", 30 * DAY_S));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await source.token();
    nowMs += 29 * DAY_S * 1000 - 1;
    await expect(source.token()).resolves.toBe("access-1");
    nowMs += 1;
    await expect(source.token()).resolves.toBe("access-2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("renews at half the lifetime when that is shorter than a day", async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse("access-1", 3600))
      .mockResolvedValueOnce(tokenResponse("access-2", 3600));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await source.token();
    nowMs += 1800 * 1000 - 1;
    await expect(source.token()).resolves.toBe("access-1");
    nowMs += 1;
    await expect(source.token()).resolves.toBe("access-2");
  });

  it("keeps a token with no expires_in until it is invalidated", async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse("access-1"))
      .mockResolvedValueOnce(tokenResponse("access-2"));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await source.token();
    nowMs += 365 * DAY_S * 1000;
    await expect(source.token()).resolves.toBe("access-1");
    source.invalidate("access-1");
    await expect(source.token()).resolves.toBe("access-2");
  });

  it("sends one token request for concurrent callers", async () => {
    fetchMock.mockResolvedValue(tokenResponse("access-1", 30 * DAY_S));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    const tokens = await Promise.all([source.token(), source.token(), source.token()]);

    expect(tokens).toEqual(["access-1", "access-1", "access-1"]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("ignores an invalidation for a token that is no longer cached", async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse("access-1"))
      .mockResolvedValueOnce(tokenResponse("access-2"));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await source.token();
    source.invalidate("access-1");
    await source.token();
    source.invalidate("access-1");
    await expect(source.token()).resolves.toBe("access-2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects with the status and body start when the endpoint refuses, then retries", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('{"error":"invalid_client"}', { status: 401 }))
      .mockResolvedValueOnce(tokenResponse("access-1"));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await expect(source.token()).rejects.toThrow(
      'token endpoint answered 401: {"error":"invalid_client"}',
    );
    await expect(source.token()).resolves.toBe("access-1");
  });

  it("rejects a response without an access_token", async () => {
    fetchMock.mockResolvedValue(new Response('{"token_type":"Bearer"}', { status: 200 }));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await expect(source.token()).rejects.toThrow("token endpoint answered with no access_token");
  });

  it("rejects a body that is not JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));
    const source = createOAuthTokenSource(options, { fetch: fetchMock, now });

    await expect(source.token()).rejects.toThrow(
      "token endpoint answered with a body that is not JSON",
    );
  });
});
