import { describe, expect, it, vi } from "vitest";

import { proxyImageHash, proxyImageTag, type ProxyImageDeps } from "./proxyImage.js";

function fakeDeps(files: Record<string, string>): ProxyImageDeps {
  return {
    listFiles: vi.fn((dir: string) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`))),
    readFile: vi.fn((path: string) => {
      const content = files[path];
      if (content === undefined) throw new Error(`missing ${path}`);
      return content;
    }),
  };
}

const baseFiles: Record<string, string> = {
  "src/sidecarProxy/main.ts": "main",
  "src/sidecarProxy/allow.ts": "allow",
  "src/sidecars/schema.ts": "schema",
  Dockerfile: "FROM node",
};

describe("proxyImageHash", () => {
  it("is stable for the same inputs", () => {
    expect(proxyImageHash(fakeDeps(baseFiles))).toBe(proxyImageHash(fakeDeps({ ...baseFiles })));
  });

  it("lists the proxy folder", () => {
    const deps = fakeDeps(baseFiles);
    proxyImageHash(deps);
    expect(deps.listFiles).toHaveBeenCalledWith("src/sidecarProxy");
  });

  it("changes when a proxy file changes", () => {
    const changed = { ...baseFiles, "src/sidecarProxy/allow.ts": "allow2" };
    expect(proxyImageHash(fakeDeps(changed))).not.toBe(proxyImageHash(fakeDeps(baseFiles)));
  });

  it("changes when the schema or Dockerfile changes", () => {
    const base = proxyImageHash(fakeDeps(baseFiles));
    expect(proxyImageHash(fakeDeps({ ...baseFiles, Dockerfile: "FROM alpine" }))).not.toBe(base);
    expect(proxyImageHash(fakeDeps({ ...baseFiles, "src/sidecars/schema.ts": "x" }))).not.toBe(
      base,
    );
  });

  it("ignores test files", () => {
    const withTest = { ...baseFiles, "src/sidecarProxy/main.test.ts": "test" };
    const deps = fakeDeps(withTest);
    expect(proxyImageHash(deps)).toBe(proxyImageHash(fakeDeps(baseFiles)));
    expect(deps.readFile).not.toHaveBeenCalledWith("src/sidecarProxy/main.test.ts");
  });
});

describe("proxyImageTag", () => {
  it("uses the first 16 hash characters", () => {
    expect(proxyImageTag("0123456789abcdef0123456789abcdef")).toBe(
      "sidecar-proxy-0123456789abcdef",
    );
  });
});
