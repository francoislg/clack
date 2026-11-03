import { describe, it, expect } from "vitest";
import { repositoryZod } from "./configSchemas.js";

describe("repositoryZod", () => {
  it("rejects the reserved name 'shared' and accepts a normal name", () => {
    const base = { url: "https://github.com/org/repo.git", description: "A repo" };

    const reserved = repositoryZod.safeParse({ ...base, name: "shared" });
    expect(reserved.success).toBe(false);
    expect(reserved.error?.issues.map((i) => i.message)).toContain(
      "Repository name 'shared' is reserved (tester shared services use the clack-svc-shared-* container namespace)",
    );

    const normal = repositoryZod.safeParse({ ...base, name: "web-app" });
    expect(normal.success).toBe(true);
  });
});
