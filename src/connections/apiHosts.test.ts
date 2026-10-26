import { describe, expect, it } from "vitest";
import { isApiHostUrl } from "./apiHosts.js";

const HOSTS = ["api.example.com", "Docs.Example.com"];

describe("isApiHostUrl", () => {
  it("allows https on a listed host", () => {
    expect(isApiHostUrl("https://api.example.com/v1/items", HOSTS)).toBe(true);
  });

  it("refuses http on a listed host", () => {
    expect(isApiHostUrl("http://api.example.com/v1/items", HOSTS)).toBe(false);
  });

  it("refuses a host outside the list", () => {
    expect(isApiHostUrl("https://evil.example.com/", HOSTS)).toBe(false);
    expect(isApiHostUrl("https://api.example.com.evil.com/", HOSTS)).toBe(false);
  });

  it("matches the host case-insensitively on both sides", () => {
    expect(isApiHostUrl("https://API.Example.COM/", HOSTS)).toBe(true);
    expect(isApiHostUrl("https://docs.example.com/", HOSTS)).toBe(true);
  });

  it("refuses a malformed URL", () => {
    expect(isApiHostUrl("not a url", HOSTS)).toBe(false);
  });

  it("refuses an explicit non-default port", () => {
    expect(isApiHostUrl("https://www.googleapis.com:8443/x", ["www.googleapis.com"])).toBe(false);
  });

  it("allows the default port, written or not", () => {
    expect(isApiHostUrl("https://www.googleapis.com:443/x", ["www.googleapis.com"])).toBe(true);
    expect(isApiHostUrl("https://www.googleapis.com/x", ["www.googleapis.com"])).toBe(true);
  });
});
