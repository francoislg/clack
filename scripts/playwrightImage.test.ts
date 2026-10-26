import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const common = read("./gce-common.sh");
const deploy = read("./gce-deploy.sh");
const compose = read("../docker-compose.tester.yml");

const pinnedImage = (): string => {
  const match = /^PLAYWRIGHT_IMAGE="([^"]+)"$/m.exec(common);
  if (!match?.[1]) throw new Error("PLAYWRIGHT_IMAGE not found in gce-common.sh");
  return match[1];
};

describe("Playwright sidecar image pin", () => {
  it("pins a tag other than latest", () => {
    const image = pinnedImage();
    expect(image).toMatch(/^mcr\.microsoft\.com\/playwright\/mcp:.+$/);
    expect(image.split(":").pop()).not.toBe("latest");
  });

  it("uses the same default in docker-compose.tester.yml", () => {
    const match = /image: \$\{PLAYWRIGHT_IMAGE:-([^}]+)\}/.exec(compose);
    expect(match?.[1]).toBe(pinnedImage());
  });

  it("never references playwright/mcp:latest", () => {
    for (const text of [common, deploy, compose]) {
      expect(text).not.toContain("playwright/mcp:latest");
    }
  });
});
