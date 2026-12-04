import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SidecarProxyDeps } from "./server.js";
import { startSidecarProxy } from "./server.js";
import { createProxyHandler } from "./handler.js";
import { createIapSigner } from "./iapSigner.js";
import { buildCredentialHeader } from "./credential.js";
import { createOAuthTokenSource, type OAuthTokenSource } from "./oauthTokens.js";

vi.mock("./handler.js", () => ({ createProxyHandler: vi.fn() }));
vi.mock("./credential.js", () => ({ buildCredentialHeader: vi.fn() }));
vi.mock("./iapSigner.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./iapSigner.js")>()),
  createIapSigner: vi.fn(),
}));
vi.mock("./oauthTokens.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./oauthTokens.js")>()),
  createOAuthTokenSource: vi.fn(),
}));

const headerEntryFile = {
  name: "metabase",
  entry: {
    kind: "header",
    port: 8123,
    upstream: "http://upstream.example:3000",
    allow: ["GET *"],
    credential: "api-key",
    header: "X-API-Key",
    format: "{secret}",
  },
};

const iapEntryFile = {
  name: "iap",
  entry: {
    kind: "googleIap",
    port: 8124,
    upstream: "https://iap.example.com",
    allow: ["GET *"],
    credential: "sa.json",
  },
};

const oauthEntryFile = {
  name: "linear",
  entry: {
    kind: "oauthClientCredentials",
    port: 8125,
    upstream: "https://mcp.linear.app",
    allow: ["* /mcp*"],
    credential: "app.json",
    tokenUrl: "https://api.linear.app/oauth/token",
    scope: "read,write",
  },
};

const oauthSecret = JSON.stringify({ clientId: "client-id", clientSecret: "client-secret" });

function fixtures(entryFile: object, secret: string): (path: string) => string {
  return (path) => {
    if (path === "/run/clack/entry.json") return JSON.stringify(entryFile);
    if (path === "/run/clack/token") return "tok\n";
    if (path.startsWith("/run/clack/secrets/")) return secret;
    throw new Error(`unexpected read ${path}`);
  };
}

describe("startSidecarProxy", () => {
  let listen: ReturnType<typeof vi.fn<SidecarProxyDeps["listen"]>>;
  let log: ReturnType<typeof vi.fn<SidecarProxyDeps["log"]>>;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  const now = () => 0;
  const handler = vi.fn();

  function deps(entryFile: object, secret: string, env: NodeJS.ProcessEnv = {}): SidecarProxyDeps {
    return { readFile: fixtures(entryFile, secret), env, log, listen, fetch: fetchMock, now };
  }

  function handlerDeps() {
    const handlerArgs = vi.mocked(createProxyHandler).mock.calls[0]?.[0];
    if (handlerArgs === undefined) throw new Error("createProxyHandler was not called");
    return handlerArgs;
  }

  beforeEach(() => {
    listen = vi.fn<SidecarProxyDeps["listen"]>();
    log = vi.fn<SidecarProxyDeps["log"]>();
    fetchMock = vi.fn<typeof fetch>();
    vi.mocked(createProxyHandler).mockReset().mockReturnValue(handler);
    vi.mocked(buildCredentialHeader).mockReset();
    vi.mocked(createIapSigner).mockReset();
    vi.mocked(createOAuthTokenSource).mockReset();
  });

  it("listens on the entry's port with the built handler", async () => {
    const readFile = vi.fn(fixtures(headerEntryFile, "secret"));
    startSidecarProxy({ ...deps(headerEntryFile, "secret"), readFile });
    expect(readFile).toHaveBeenCalledWith("/run/clack/secrets/api-key");
    expect(listen).toHaveBeenCalledWith(handler, 8123);
    expect(createProxyHandler).toHaveBeenCalledWith(
      expect.objectContaining({ name: "metabase", token: "tok", allowLoopback: false, log }),
    );
    const header = { name: "x-api-key", value: "secret" };
    vi.mocked(buildCredentialHeader).mockResolvedValue(header);
    await expect(handlerDeps().credentialHeader()).resolves.toBe(header);
    expect(buildCredentialHeader).toHaveBeenCalledWith(headerEntryFile.entry, "secret", {});
  });

  it("enables loopback from the env flag", () => {
    startSidecarProxy(deps(headerEntryFile, "secret", { CLACK_SIDECAR_ALLOW_LOOPBACK: "1" }));
    expect(createProxyHandler).toHaveBeenCalledWith(
      expect.objectContaining({ allowLoopback: true }),
    );
  });

  it("refuses a custom entry", () => {
    const custom = { name: "x", entry: { kind: "custom", port: 8000, image: "a:1" } };
    expect(() => startSidecarProxy(deps(custom, ""))).toThrow(/entry\.json is invalid/);
    expect(listen).not.toHaveBeenCalled();
  });

  it("refuses a bad name", () => {
    const badName = { ...headerEntryFile, name: "Bad_Name" };
    expect(() => startSidecarProxy(deps(badName, ""))).toThrow(/entry\.json is invalid/);
    expect(listen).not.toHaveBeenCalled();
  });

  it("builds the IAP signer with the default audience", async () => {
    const key = { private_key: "pem", client_email: "sa@example.com" };
    const signer = vi.fn<() => string>().mockReturnValue("jwt");
    vi.mocked(createIapSigner).mockReturnValue(signer);
    startSidecarProxy(deps(iapEntryFile, JSON.stringify(key)));
    expect(createIapSigner).toHaveBeenCalledWith(key, "https://iap.example.com/*");
    expect(listen).toHaveBeenCalledWith(handler, 8124);
    await handlerDeps().credentialHeader();
    expect(buildCredentialHeader).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "googleIap", authHeader: "authorization" }),
      JSON.stringify(key),
      { signer },
    );
  });

  it("fails at startup, naming the sidecar, when the signer cannot sign", () => {
    const key = { private_key: "not-a-pem", client_email: "sa@example.com" };
    vi.mocked(createIapSigner).mockReturnValue(
      vi.fn<() => string>().mockImplementation(() => {
        throw new Error("unsupported key");
      }),
    );
    expect(() => startSidecarProxy(deps(iapEntryFile, JSON.stringify(key)))).toThrow(
      "sidecar iap: cannot build the credential header: unsupported key",
    );
    expect(createProxyHandler).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("builds the OAuth token source from the entry and the credential file", async () => {
    const tokens = {
      token: vi.fn<OAuthTokenSource["token"]>(),
      invalidate: vi.fn<OAuthTokenSource["invalidate"]>(),
    };
    vi.mocked(createOAuthTokenSource).mockReturnValue(tokens);
    startSidecarProxy(deps(oauthEntryFile, oauthSecret));
    expect(createOAuthTokenSource).toHaveBeenCalledWith(
      {
        tokenUrl: "https://api.linear.app/oauth/token",
        scope: "read,write",
        clientId: "client-id",
        clientSecret: "client-secret",
      },
      { fetch: fetchMock, now },
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(listen).toHaveBeenCalledWith(handler, 8125);
    await handlerDeps().credentialHeader();
    expect(buildCredentialHeader).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "oauthClientCredentials", authHeader: "authorization" }),
      oauthSecret,
      { tokens },
    );
  });

  it("drops a bearer token the upstream rejected", () => {
    const tokens = {
      token: vi.fn<OAuthTokenSource["token"]>(),
      invalidate: vi.fn<OAuthTokenSource["invalidate"]>(),
    };
    vi.mocked(createOAuthTokenSource).mockReturnValue(tokens);
    startSidecarProxy(deps(oauthEntryFile, oauthSecret));
    handlerDeps().credentialRejected("Bearer access-1");
    expect(tokens.invalidate).toHaveBeenCalledWith("access-1");
  });

  it("refuses an OAuth credential file without clientId and clientSecret", () => {
    expect(() =>
      startSidecarProxy(deps(oauthEntryFile, JSON.stringify({ clientId: "x" }))),
    ).toThrow(/must hold \{ "clientId", "clientSecret" \}/);
    expect(listen).not.toHaveBeenCalled();
  });
});
