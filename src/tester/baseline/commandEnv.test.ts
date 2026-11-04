import { describe, expect, it } from "vitest";
import {
  type AppEnvInput,
  buildAppEnv,
  buildCommandEnv,
  offsetPorts,
  slotPrefix,
} from "./commandEnv.js";

function makeInput(overrides: Partial<AppEnvInput> = {}): AppEnvInput {
  return {
    baseline: { env: {}, modeEnv: {}, ports: {} },
    mode: "shared",
    slot: 1,
    mysql: { host: "db", port: 3306, database: "s1_app", user: "root", password: "pw" },
    baselineDatabase: "base_app",
    prefix: "s1",
    ...overrides,
  };
}

describe("buildAppEnv", () => {
  it("applies env, then modeEnv, then core values", () => {
    const env = buildAppEnv(
      makeInput({
        baseline: {
          env: { A: "env", B: "env", MYSQL_HOST: "from-env" },
          modeEnv: { shared: { B: "mode", MYSQL_DATABASE: "from-mode" } },
          ports: {},
        },
      }),
    );
    expect(env).toEqual({
      A: "env",
      B: "mode",
      MYSQL_HOST: "db",
      MYSQL_PORT: "3306",
      MYSQL_USER: "root",
      MYSQL_PASSWORD: "pw",
      MYSQL_DATABASE: "s1_app",
      BASELINE_MYSQL_DATABASE: "base_app",
    });
  });

  it("selects the modeEnv entry for the run's mode", () => {
    const baseline = {
      env: {},
      modeEnv: { shared: { M: "shared" }, clone: { M: "clone" }, isolated: { M: "isolated" } },
      ports: {},
    };
    expect(buildAppEnv(makeInput({ baseline, mode: "clone" })).M).toBe("clone");
    expect(buildAppEnv(makeInput({ baseline, mode: "isolated" })).M).toBe("isolated");
    expect(
      buildAppEnv(makeInput({ baseline: { ...baseline, modeEnv: {} }, mode: "clone" })).M,
    ).toBeUndefined();
  });

  it("omits typesense, redis and prefix keys when not given", () => {
    const env = buildAppEnv(makeInput());
    expect(Object.keys(env).some((k) => k.startsWith("TYPESENSE_"))).toBe(false);
    expect(Object.keys(env).some((k) => k.startsWith("REDIS_"))).toBe(false);
    expect(env.APP_PREFIX).toBeUndefined();
  });

  it("adds typesense, redis and prefix keys when given", () => {
    const env = buildAppEnv(
      makeInput({
        baseline: { env: {}, modeEnv: {}, ports: {}, prefixEnv: "APP_PREFIX" },
        typesense: { host: "ts", port: 8108, apiKey: "key" },
        redis: { host: "redis", port: 6379 },
      }),
    );
    expect(env).toMatchObject({
      TYPESENSE_HOST: "ts",
      TYPESENSE_PORT: "8108",
      TYPESENSE_PROTOCOL: "http",
      TYPESENSE_API_KEY: "key",
      REDIS_HOST: "redis",
      REDIS_PORT: "6379",
      APP_PREFIX: "s1",
    });
  });

  it("offsets ports by slot, overriding other sources", () => {
    const baseline = { env: { PORT: "1" }, modeEnv: {}, ports: { PORT: 3041 } };
    expect(buildAppEnv(makeInput({ baseline, slot: 1 })).PORT).toBe("3041");
    expect(buildAppEnv(makeInput({ baseline, slot: 2 })).PORT).toBe("3051");
  });

  it("throws on an invalid slot", () => {
    expect(() => buildAppEnv(makeInput({ slot: 0 }))).toThrow("Invalid tester slot: 0");
  });
});

describe("offsetPorts / slotPrefix", () => {
  it("leaves slot 1 unchanged and shifts slot 2 by 10", () => {
    expect(offsetPorts({ PORT: 3041 }, 1)).toEqual({ PORT: "3041" });
    expect(offsetPorts({ PORT: 3041 }, 2)).toEqual({ PORT: "3051" });
  });

  it("throws on invalid slots", () => {
    for (const slot of [0, -1, 1.5, Number.NaN]) {
      expect(() => offsetPorts({}, slot)).toThrow(`Invalid tester slot: ${slot}`);
      expect(() => slotPrefix(slot)).toThrow(`Invalid tester slot: ${slot}`);
    }
  });

  it("builds the slot prefix", () => {
    expect(slotPrefix(3)).toBe("s3");
  });
});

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
