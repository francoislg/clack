import { describe, expect, it, vi } from "vitest";
import type { ServiceConfigFileDeps } from "../serviceConfigFile.js";
import { loadRepoServices } from "./config.js";

const PATH = "cfg/acme/services.json";

const DB_SERVICE = {
  name: "db",
  image: "mongo:8",
  memoryMb: 512,
  port: 27017,
  runEnv: { ACME_DB_URL: "mongodb://{host}:{port}" },
};

function depsWith(content: string | null) {
  const resolveInstructionFile = vi.fn<ServiceConfigFileDeps["resolveInstructionFile"]>(() =>
    content === null ? null : PATH,
  );
  const readTextFile = vi.fn<ServiceConfigFileDeps["readTextFile"]>(() => content ?? "");
  const deps: ServiceConfigFileDeps = { resolveInstructionFile, readTextFile };
  return { deps, resolveInstructionFile, readTextFile };
}

function fileWith(services: object[]): string {
  return JSON.stringify({ services });
}

function errorFor(content: string): string | null {
  const { deps } = depsWith(content);
  const result = loadRepoServices("acme", deps);
  return result.ok ? null : result.error;
}

describe("loadRepoServices", () => {
  it("returns null services when no file exists", () => {
    const { deps, resolveInstructionFile, readTextFile } = depsWith(null);
    expect(loadRepoServices("acme", deps)).toEqual({ ok: true, services: null });
    expect(resolveInstructionFile).toHaveBeenCalledWith("acme/services.json");
    expect(readTextFile).not.toHaveBeenCalled();
  });

  it("loads a valid file", () => {
    const { deps, readTextFile } = depsWith(fileWith([DB_SERVICE]));
    expect(loadRepoServices("acme", deps)).toEqual({ ok: true, services: [DB_SERVICE] });
    expect(readTextFile).toHaveBeenCalledWith(PATH);
  });

  it("names the path when the JSON is invalid", () => {
    expect(errorFor("{ not json")).toContain(`Invalid JSON in ${PATH}`);
  });

  it("rejects duplicate service names", () => {
    expect(errorFor(fileWith([DB_SERVICE, DB_SERVICE]))).toContain("duplicate service name 'db'");
  });

  it("rejects an unknown runEnv placeholder", () => {
    const content = fileWith([
      { ...DB_SERVICE, runEnv: { ACME_DB_URL: "mongodb://{user}@{host}:{port}" } },
    ]);
    expect(errorFor(content)).toContain("unknown placeholder '{user}'");
  });

  it("rejects a runEnv key from the agent env allowlist", () => {
    const content = fileWith([{ ...DB_SERVICE, runEnv: { PATH: "/bin" } }]);
    expect(errorFor(content)).toContain("'PATH' is reserved");
  });

  it("rejects CLACK_SERVICE_SLOT as a runEnv key", () => {
    const content = fileWith([{ ...DB_SERVICE, runEnv: { CLACK_SERVICE_SLOT: "1" } }]);
    expect(errorFor(content)).toContain("'CLACK_SERVICE_SLOT' is reserved");
  });

  it("rejects a lowercase runEnv key", () => {
    const content = fileWith([{ ...DB_SERVICE, runEnv: { acme_db_url: "x" } }]);
    expect(errorFor(content)).toContain("must be an uppercase environment variable name");
  });

  it("rejects an empty services array", () => {
    expect(errorFor(fileWith([]))).not.toBeNull();
  });
});
