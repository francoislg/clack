import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SidecarProxyDeps } from "./server.js";
import { startSidecarProxy } from "./server.js";
import { createProxyHandler } from "./handler.js";
import { createIapSigner } from "./iapSigner.js";
import { buildCredentialHeader } from "./credential.js";

vi.mock("./handler.js", () => ({ createProxyHandler: vi.fn() }));
vi.mock("./credential.js", () => ({ buildCredentialHeader: vi.fn() }));
vi.mock("./iapSigner.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./iapSigner.js")>()),
  createIapSigner: vi.fn(),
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
  const handler = vi.fn();

  beforeEach(() => {
    listen = vi.fn<SidecarProxyDeps["listen"]>();
    log = vi.fn<SidecarProxyDeps["log"]>();
    vi.mocked(createProxyHandler).mockReset().mockReturnValue(handler);
    vi.mocked(buildCredentialHeader).mockReset();
    vi.mocked(createIapSigner).mockReset();
  });

  it("listens on the entry's port with the built handler", () => {
    const readFile = vi.fn(fixtures(headerEntryFile, "secret"));
    startSidecarProxy({ readFile, env: {}, log, listen });
    expect(readFile).toHaveBeenCalledWith("/run/clack/secrets/api-key");
    expect(listen).toHaveBeenCalledWith(handler, 8123);
    expect(createProxyHandler).toHaveBeenCalledWith(
      expect.objectContaining({ name: "metabase", token: "tok", allowLoopback: false, log }),
    );
    const header = { name: "x-api-key", value: "secret" };
    vi.mocked(buildCredentialHeader).mockReturnValue(header);
    const deps = vi.mocked(createProxyHandler).mock.calls[0]?.[0];
    expect(deps?.credentialHeader()).toBe(header);
    expect(buildCredentialHeader).toHaveBeenCalledWith(headerEntryFile.entry, "secret", undefined);
  });

  it("enables loopback from the env flag", () => {
    startSidecarProxy({
      readFile: fixtures(headerEntryFile, "secret"),
      env: { CLACK_SIDECAR_ALLOW_LOOPBACK: "1" },
      log,
      listen,
    });
    expect(createProxyHandler).toHaveBeenCalledWith(
      expect.objectContaining({ allowLoopback: true }),
    );
  });

  it("refuses a custom entry", () => {
    const custom = { name: "x", entry: { kind: "custom", port: 8000, image: "a:1" } };
    expect(() =>
      startSidecarProxy({ readFile: fixtures(custom, ""), env: {}, log, listen }),
    ).toThrow(/entry\.json is invalid/);
    expect(listen).not.toHaveBeenCalled();
  });

  it("refuses a bad name", () => {
    const badName = { ...headerEntryFile, name: "Bad_Name" };
    expect(() =>
      startSidecarProxy({ readFile: fixtures(badName, ""), env: {}, log, listen }),
    ).toThrow(/entry\.json is invalid/);
    expect(listen).not.toHaveBeenCalled();
  });

  it("builds the IAP signer with the default audience", () => {
    const key = { private_key: "pem", client_email: "sa@example.com" };
    const signer = vi.fn<() => string>();
    vi.mocked(createIapSigner).mockReturnValue(signer);
    startSidecarProxy({
      readFile: fixtures(iapEntryFile, JSON.stringify(key)),
      env: {},
      log,
      listen,
    });
    expect(createIapSigner).toHaveBeenCalledWith(key, "https://iap.example.com/*");
    expect(listen).toHaveBeenCalledWith(handler, 8124);
    const deps = vi.mocked(createProxyHandler).mock.calls[0]?.[0];
    deps?.credentialHeader();
    expect(buildCredentialHeader).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "googleIap", authHeader: "authorization" }),
      JSON.stringify(key),
      signer,
    );
  });

  it("builds the credential header once at startup", () => {
    startSidecarProxy({ readFile: fixtures(headerEntryFile, "secret"), env: {}, log, listen });
    expect(buildCredentialHeader).toHaveBeenCalledOnce();
    expect(buildCredentialHeader).toHaveBeenCalledWith(headerEntryFile.entry, "secret", undefined);
  });

  it("fails at startup, naming the sidecar, when the signer cannot sign", () => {
    const key = { private_key: "not-a-pem", client_email: "sa@example.com" };
    vi.mocked(createIapSigner).mockReturnValue(vi.fn<() => string>());
    vi.mocked(buildCredentialHeader).mockImplementation(() => {
      throw new Error("unsupported key");
    });
    expect(() =>
      startSidecarProxy({
        readFile: fixtures(iapEntryFile, JSON.stringify(key)),
        env: {},
        log,
        listen,
      }),
    ).toThrow("sidecar iap: cannot build the credential header: unsupported key");
    expect(createProxyHandler).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });
});
