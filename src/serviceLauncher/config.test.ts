import { describe, it, expect } from "vitest";
import { readLauncherConfig } from "./config.js";

describe("readLauncherConfig", () => {
  it("parses every variable", () => {
    expect(
      readLauncherConfig({
        LAUNCHER_IMAGE_ALLOWLIST: " mysql:8.0 , ,redis:7,",
        LAUNCHER_BUDGET_MB: "1024",
        LAUNCHER_PORT: "8080",
        LAUNCHER_DOCKER_SOCKET: "/tmp/docker.sock",
      }),
    ).toEqual({
      imageAllowlist: ["mysql:8.0", "redis:7"],
      budgetMb: 1024,
      port: 8080,
      dockerSocket: "/tmp/docker.sock",
      allowLoopbackPublish: false,
    });
  });

  it("leaves loopback publishing off when the variable is absent", () => {
    expect(readLauncherConfig({ LAUNCHER_BUDGET_MB: "1" }).allowLoopbackPublish).toBe(false);
  });

  it.each([
    ["true", true],
    ["1", true],
    ["false", false],
    ["0", false],
  ])("reads loopback publishing %s as %s", (value, expected) => {
    expect(
      readLauncherConfig({ LAUNCHER_BUDGET_MB: "1", LAUNCHER_ALLOW_LOOPBACK_PUBLISH: value })
        .allowLoopbackPublish,
    ).toBe(expected);
  });

  it("throws on a loopback publishing value other than true or false", () => {
    expect(() =>
      readLauncherConfig({ LAUNCHER_BUDGET_MB: "1", LAUNCHER_ALLOW_LOOPBACK_PUBLISH: "yes" }),
    ).toThrow(/must be true or false[\s\S]*LAUNCHER_ALLOW_LOOPBACK_PUBLISH/);
  });

  it("applies defaults and accepts an empty allowlist", () => {
    expect(readLauncherConfig({ LAUNCHER_BUDGET_MB: "0" })).toEqual({
      imageAllowlist: [],
      budgetMb: 0,
      port: 2375,
      dockerSocket: "/var/run/docker.sock",
      allowLoopbackPublish: false,
    });
  });

  it.each([undefined, "", "-1", "1.5", "lots"])("throws on budget %s", (budget) => {
    expect(() => readLauncherConfig({ LAUNCHER_BUDGET_MB: budget })).toThrow(/LAUNCHER_BUDGET_MB/);
  });

  it("throws on an invalid port", () => {
    expect(() => readLauncherConfig({ LAUNCHER_BUDGET_MB: "1", LAUNCHER_PORT: "abc" })).toThrow(
      /LAUNCHER_PORT/,
    );
  });
});
