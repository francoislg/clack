import { describe, expect, it, vi } from "vitest";
import { resolveServiceAccess, type ServiceAccessDeps } from "./access.js";

function deps(dockerenv: boolean) {
  return { existsSync: vi.fn<ServiceAccessDeps["existsSync"]>().mockReturnValue(dockerenv) };
}

describe("resolveServiceAccess", () => {
  it("uses the 'network' override even without /.dockerenv", () => {
    const d = deps(false);
    expect(resolveServiceAccess({ enabled: true, serviceAccess: "network" }, d)).toBe("network");
  });

  it("uses the 'loopback' override even with /.dockerenv", () => {
    const d = deps(true);
    expect(resolveServiceAccess({ enabled: true, serviceAccess: "loopback" }, d)).toBe("loopback");
  });

  it("returns 'network' when unset and /.dockerenv exists", () => {
    const d = deps(true);
    expect(resolveServiceAccess({ enabled: true }, d)).toBe("network");
    expect(d.existsSync).toHaveBeenCalledWith("/.dockerenv");
  });

  it("returns 'loopback' when unset and /.dockerenv is absent", () => {
    const d = deps(false);
    expect(resolveServiceAccess({ enabled: true }, d)).toBe("loopback");
    expect(d.existsSync).toHaveBeenCalledWith("/.dockerenv");
  });

  it("detects the environment when tester config is undefined", () => {
    const inContainer = deps(true);
    expect(resolveServiceAccess(undefined, inContainer)).toBe("network");
    const onHost = deps(false);
    expect(resolveServiceAccess(undefined, onHost)).toBe("loopback");
  });
});
