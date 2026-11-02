import { describe, expect, it } from "vitest";

import { parseContainers, parseNetworks } from "./gather.js";

const line = (fields: Record<string, string>): string => JSON.stringify(fields);

describe("parseContainers", () => {
  it("reads name, running state and the hash label", () => {
    const output = [
      line({ Names: "clack-sc-a", State: "running", Labels: "x=1,clack.sidecar-hash=abc" }),
      line({ Names: "clack-sc-b", State: "exited", Labels: "x=1" }),
      "",
    ].join("\n");
    expect(parseContainers(output)).toEqual([
      { name: "clack-sc-a", running: true, hashLabel: "abc" },
      { name: "clack-sc-b", running: false, hashLabel: undefined },
    ]);
  });

  it("treats a missing Labels field as no labels", () => {
    expect(parseContainers(line({ Names: "clack-sc-a", State: "created" }))).toEqual([
      { name: "clack-sc-a", running: false, hashLabel: undefined },
    ]);
  });

  it("drops names without the sidecar prefix", () => {
    const output = line({ Names: "clack", State: "running", Labels: "" });
    expect(parseContainers(output)).toEqual([]);
  });

  it("skips lines that are not container objects", () => {
    const output = [
      "not json",
      line({ Names: "clack-sc-a" }),
      "42",
      line({ Names: "clack-sc-b", State: "running", Labels: "" }),
    ].join("\n");
    expect(parseContainers(output)).toEqual([
      { name: "clack-sc-b", running: true, hashLabel: undefined },
    ]);
  });
});

describe("parseNetworks", () => {
  it("keeps only sidecar networks", () => {
    expect(parseNetworks("clack-sc-a\nbridge\n clack-sc-b \n\nclack\n")).toEqual([
      "clack-sc-a",
      "clack-sc-b",
    ]);
  });
});
