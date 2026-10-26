import { beforeEach, describe, expect, it, vi } from "vitest";
import { readPluginSecret } from "../pluginSecrets.js";
import { registerSecret } from "../secretRedaction.js";
import { getProvider, type RegisteredProvider } from "./registry.js";
import {
  clientCredentials,
  CONNECTION_HTTP_TIMEOUT_MS,
  postTokenEndpoint,
  setClientCredentials,
  TokenEndpointError,
} from "./tokenEndpoint.js";

vi.mock("./registry.js", () => ({ getProvider: vi.fn() }));
vi.mock("../pluginSecrets.js", () => ({ readPluginSecret: vi.fn() }));
vi.mock("../secretRedaction.js", () => ({ registerSecret: vi.fn() }));

const PROVIDER: RegisteredProvider = {
  ownerPlugin: "google",
  spec: {
    key: "google",
    label: "Google",
    authorizeUrl: "https://accounts.example.com/auth",
    tokenUrl: "https://oauth.example.com/token",
    clientIdKey: "CLIENT_ID",
    clientSecretKey: "CLIENT_SECRET",
    baseScopes: ["openid"],
    account: { issuers: ["https://issuer.example.com"], emailClaim: "email", require: [] },
    apiHosts: ["api.example.com"],
  },
};

const { clientSecretKey: _clientSecretKey, ...PUBLIC_SPEC } = PROVIDER.spec;
const PUBLIC_PROVIDER: RegisteredProvider = { ownerPlugin: "google", spec: PUBLIC_SPEC };

const TOKEN_PARAMS_PROVIDER: RegisteredProvider = {
  ownerPlugin: "google",
  spec: { ...PROVIDER.spec, tokenParams: [["resource", "https://mcp.acme.example"]] },
};

const SECRETS: { [key: string]: string } = { CLIENT_ID: "cid", CLIENT_SECRET: "csecret" };

function jsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("tokenEndpoint", () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = vi.fn<typeof fetch>();
    vi.mocked(getProvider).mockReturnValue(PROVIDER);
    vi.mocked(readPluginSecret).mockImplementation((_plugin, key) => SECRETS[key]);
  });

  describe("clientCredentials", () => {
    it("reads the id and secret from the declaring plugin's secrets", () => {
      expect(clientCredentials("google")).toEqual({ clientId: "cid", clientSecret: "csecret" });
      expect(readPluginSecret).toHaveBeenCalledWith("google", "CLIENT_ID");
      expect(readPluginSecret).toHaveBeenCalledWith("google", "CLIENT_SECRET");
    });

    it("throws naming the missing key", () => {
      vi.mocked(readPluginSecret).mockImplementation((_plugin, key) =>
        key === "CLIENT_ID" ? "cid" : undefined,
      );
      expect(() => clientCredentials("google")).toThrow(/CLIENT_SECRET/);
    });

    it("reads only the id for a public client", () => {
      vi.mocked(getProvider).mockReturnValue(PUBLIC_PROVIDER);
      expect(clientCredentials("google")).toEqual({ clientId: "cid" });
      expect(readPluginSecret).toHaveBeenCalledTimes(1);
      expect(readPluginSecret).toHaveBeenCalledWith("google", "CLIENT_ID");
    });

    it("throws naming the client id key when a public client's id is missing", () => {
      vi.mocked(getProvider).mockReturnValue(PUBLIC_PROVIDER);
      vi.mocked(readPluginSecret).mockReturnValue(undefined);
      expect(() => clientCredentials("google")).toThrow(/CLIENT_ID/);
    });

    it("throws for an unregistered provider", () => {
      vi.mocked(getProvider).mockReturnValue(undefined);
      expect(() => clientCredentials("nope")).toThrow(/not registered/);
    });
  });

  describe("setClientCredentials", () => {
    it("sets the client id and secret beside the body's existing fields", () => {
      const body = new URLSearchParams({ token: "refresh-1" });
      setClientCredentials(body, "google");
      expect(Object.fromEntries(body)).toEqual({
        token: "refresh-1",
        client_id: "cid",
        client_secret: "csecret",
      });
    });

    it("sets only the client id for a public client", () => {
      vi.mocked(getProvider).mockReturnValue(PUBLIC_PROVIDER);
      const body = new URLSearchParams({ token: "refresh-1" });
      setClientCredentials(body, "google");
      expect(Object.fromEntries(body)).toEqual({ token: "refresh-1", client_id: "cid" });
    });
  });

  describe("postTokenEndpoint", () => {
    it("posts form-encoded params with the client credentials and registers tokens", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          access_token: "at",
          refresh_token: "rt",
          expires_in: 3600,
          scope: "openid",
        }),
      );
      const result = await postTokenEndpoint(
        "google",
        new URLSearchParams({ grant_type: "refresh_token", refresh_token: "old" }),
        { fetch: fetchMock },
      );
      expect(result).toEqual({
        access_token: "at",
        refresh_token: "rt",
        expires_in: 3600,
        scope: "openid",
      });
      const [url, init] = fetchMock.mock.calls[0] ?? [];
      expect(url).toBe("https://oauth.example.com/token");
      expect(init?.method).toBe("POST");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const body = new URLSearchParams(String(init?.body));
      expect(Object.fromEntries(body)).toEqual({
        grant_type: "refresh_token",
        refresh_token: "old",
        client_id: "cid",
        client_secret: "csecret",
      });
      expect(registerSecret).toHaveBeenCalledWith("at");
      expect(registerSecret).toHaveBeenCalledWith("rt");
    });

    it("sends client_id and no client_secret for a public client", async () => {
      vi.mocked(getProvider).mockReturnValue(PUBLIC_PROVIDER);
      fetchMock.mockResolvedValue(jsonResponse({ access_token: "at" }));
      await postTokenEndpoint(
        "google",
        new URLSearchParams({ grant_type: "refresh_token", refresh_token: "old" }),
        { fetch: fetchMock },
      );
      const body = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(Object.fromEntries(body)).toEqual({
        grant_type: "refresh_token",
        refresh_token: "old",
        client_id: "cid",
      });
    });

    it.each([
      ["authorization_code", { code: "c", code_verifier: "v", redirect_uri: "http://127.0.0.1" }],
      ["refresh_token", { refresh_token: "old" }],
    ])("adds the provider's token params to a %s request", async (grantType, fields) => {
      vi.mocked(getProvider).mockReturnValue(TOKEN_PARAMS_PROVIDER);
      fetchMock.mockResolvedValue(jsonResponse({ access_token: "at" }));
      await postTokenEndpoint("google", new URLSearchParams({ grant_type: grantType, ...fields }), {
        fetch: fetchMock,
      });
      const body = new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(Object.fromEntries(body)).toEqual({
        grant_type: grantType,
        ...fields,
        client_id: "cid",
        client_secret: "csecret",
        resource: "https://mcp.acme.example",
      });
    });

    it("throws a TokenEndpointError carrying the OAuth error code on non-2xx", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ error: "invalid_grant" }, 400));
      const error = await postTokenEndpoint("google", new URLSearchParams(), {
        fetch: fetchMock,
      }).catch((e: Error) => e);
      expect(error).toBeInstanceOf(TokenEndpointError);
      expect(error).toMatchObject({ code: "invalid_grant", status: 400 });
    });

    it("throws with a null code when the error body is not JSON", async () => {
      fetchMock.mockResolvedValue(new Response("oops", { status: 500 }));
      await expect(
        postTokenEndpoint("google", new URLSearchParams(), { fetch: fetchMock }),
      ).rejects.toMatchObject({ code: null, status: 500 });
    });

    it("throws a TokenEndpointError when the request times out", async () => {
      const controller = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
      fetchMock.mockImplementation(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      );
      const pending = postTokenEndpoint("google", new URLSearchParams(), {
        fetch: fetchMock,
      }).catch((e: Error) => e);
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
      const error = await pending;
      expect(timeout).toHaveBeenCalledWith(CONNECTION_HTTP_TIMEOUT_MS);
      expect(error).toBeInstanceOf(TokenEndpointError);
      expect(error).toMatchObject({ code: null, status: 0 });
      expect(registerSecret).not.toHaveBeenCalled();
    });

    it("throws on a 2xx body without an access token", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ token_type: "Bearer" }));
      await expect(
        postTokenEndpoint("google", new URLSearchParams(), { fetch: fetchMock }),
      ).rejects.toBeInstanceOf(TokenEndpointError);
      expect(registerSecret).not.toHaveBeenCalled();
    });
  });
});
