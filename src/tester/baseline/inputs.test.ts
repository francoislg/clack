import { describe, it, expect, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { baselineConfigFingerprint } from "./inputs.js";
import {
  testerBaselineSchema,
  type SharedTesterServiceSpec,
  type TesterBaseline,
} from "../servicesConfig.js";
import { canonicalJson, settingsFingerprint } from "../sharedServices.js";

vi.mock("../sharedServices.js", () => ({
  canonicalJson: vi.fn((value: unknown) => JSON.stringify(value)),
  settingsFingerprint: vi.fn((spec: SharedTesterServiceSpec) => `fp-${spec.name}-${spec.memoryMb}`),
}));

const MYSQL: SharedTesterServiceSpec = {
  name: "mysql",
  image: "mysql:8",
  memoryMb: 1024,
  port: 3306,
};
const REDIS: SharedTesterServiceSpec = {
  name: "redis",
  image: "redis:7",
  memoryMb: 64,
  port: 6379,
};

let baseline: TesterBaseline;

beforeEach(() => {
  vi.mocked(settingsFingerprint).mockImplementation((spec) => `fp-${spec.name}-${spec.memoryMb}`);
  vi.mocked(canonicalJson).mockImplementation((value) => JSON.stringify(value));
  baseline = testerBaselineSchema.parse({ build: "b", check: "c" });
});

describe("baselineConfigFingerprint", () => {
  it("is stable for the same inputs, whatever the service order", () => {
    assert.equal(
      baselineConfigFingerprint(baseline, [MYSQL, REDIS]),
      baselineConfigFingerprint(baseline, [REDIS, MYSQL]),
    );
    expect(settingsFingerprint).toHaveBeenCalledWith(MYSQL);
  });

  it("hashes the canonical JSON of the declaration and the sorted service fingerprints", () => {
    baselineConfigFingerprint(baseline, [REDIS, MYSQL]);
    expect(canonicalJson).toHaveBeenCalledWith({
      baseline,
      services: ["mysql:fp-mysql-1024", "redis:fp-redis-64"],
    });
  });

  it("changes when the baseline declaration changes", () => {
    const edited = testerBaselineSchema.parse({ build: "b2", check: "c" });
    assert.notEqual(
      baselineConfigFingerprint(baseline, [MYSQL]),
      baselineConfigFingerprint(edited, [MYSQL]),
    );
  });

  it("changes when a shared service's settings fingerprint changes", () => {
    const before = baselineConfigFingerprint(baseline, [MYSQL]);
    vi.mocked(settingsFingerprint).mockReturnValue("other");
    assert.notEqual(baselineConfigFingerprint(baseline, [MYSQL]), before);
  });
});
