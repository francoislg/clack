import { describe, it, expect } from "vitest";
import { matchesAllow } from "./allow.js";

describe("matchesAllow", () => {
  it("matches any method with a * method", () => {
    expect(matchesAllow(["* /api/x"], "DELETE", "/api/x")).toBe(true);
  });

  it("matches any path with a * glob", () => {
    expect(matchesAllow(["GET *"], "GET", "/a/b/c")).toBe(true);
    expect(matchesAllow(["GET *"], "POST", "/a/b/c")).toBe(false);
  });

  it("lets * span slashes", () => {
    expect(matchesAllow(["POST /api/card/*/query*"], "POST", "/api/card/12/query/json")).toBe(true);
  });

  it("treats dots literally", () => {
    expect(matchesAllow(["GET /file.json"], "GET", "/file.json")).toBe(true);
    expect(matchesAllow(["GET /file.json"], "GET", "/fileXjson")).toBe(false);
  });

  it("requires the glob to match the whole path", () => {
    expect(matchesAllow(["POST /api/dataset"], "POST", "/api/dataset/extra")).toBe(false);
    expect(matchesAllow(["POST /api/dataset"], "POST", "/v1/api/dataset")).toBe(false);
  });
});
