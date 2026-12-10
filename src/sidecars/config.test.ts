import { beforeEach, describe, expect, it, vi, type Mocked } from "vitest";
import { resolve } from "node:path";
import { getDataDir } from "../config.js";
import { getSidecarsPath, loadSidecars, type SidecarsLoaderDeps } from "./config.js";

vi.mock("../config.js", () => ({ getDataDir: vi.fn() }));

const PATH = "/data/sidecars.json";

describe("loadSidecars", () => {
  let deps: Mocked<SidecarsLoaderDeps>;

  beforeEach(() => {
    deps = {
      readFile: vi.fn<SidecarsLoaderDeps["readFile"]>(),
      exists: vi.fn<SidecarsLoaderDeps["exists"]>(),
    };
  });

  it("returns {} for an absent file without reading it", () => {
    deps.exists.mockReturnValue(false);
    expect(loadSidecars(PATH, deps)).toEqual({});
    expect(deps.exists).toHaveBeenCalledWith(PATH);
    expect(deps.readFile).not.toHaveBeenCalled();
  });

  it("returns the parsed file with defaults applied", () => {
    deps.exists.mockReturnValue(true);
    deps.readFile.mockReturnValue(
      JSON.stringify({
        "metabase-iap": {
          kind: "googleIap",
          port: 8080,
          upstream: "https://metabase.example.com",
          allow: ["GET *"],
          credential: "sa.json",
        },
      }),
    );
    expect(loadSidecars(PATH, deps)).toEqual({
      "metabase-iap": {
        kind: "googleIap",
        port: 8080,
        upstream: "https://metabase.example.com",
        allow: ["GET *"],
        credential: "sa.json",
        authHeader: "authorization",
      },
    });
    expect(deps.readFile).toHaveBeenCalledWith(PATH);
  });

  it("throws on invalid JSON", () => {
    deps.exists.mockReturnValue(true);
    deps.readFile.mockReturnValue("{not json");
    expect(() => loadSidecars(PATH, deps)).toThrow(`${PATH} is not valid JSON`);
  });

  it("throws on a schema failure, naming the path", () => {
    deps.exists.mockReturnValue(true);
    deps.readFile.mockReturnValue(JSON.stringify({ Bad: { kind: "nope" } }));
    expect(() => loadSidecars(PATH, deps)).toThrow(`${PATH} is invalid`);
  });
});

describe("getSidecarsPath", () => {
  it("resolves sidecars.json under the data dir", () => {
    vi.mocked(getDataDir).mockReturnValue("/srv/data");
    expect(getSidecarsPath()).toBe(resolve("/srv/data", "sidecars.json"));
  });
});
