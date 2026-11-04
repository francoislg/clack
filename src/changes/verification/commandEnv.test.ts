import { describe, expect, it } from "vitest";
import { buildCommandEnv } from "./commandEnv.js";

describe("buildCommandEnv", () => {
  it("keeps allowlisted keys, drops others and spreads the app env", () => {
    const env = buildCommandEnv(
      { PORT: "3041", PATH: "/app/bin" },
      { PATH: "/usr/bin", HOME: "/home/u", SLACK_BOT_TOKEN: "secret", TZ: undefined },
    );
    expect(env).toEqual({ PATH: "/app/bin", HOME: "/home/u", PORT: "3041" });
  });

  it("keeps PATH from the source", () => {
    expect(buildCommandEnv({}, { PATH: "/usr/bin", SLACK_BOT_TOKEN: "x" })).toEqual({
      PATH: "/usr/bin",
    });
  });
});
