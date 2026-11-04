import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { meetsMinimumRole } from "../permissions.js";
import { whereValueZod, type ConversationKind, type WherePlace } from "./gate.js";
import {
  builtInMinRolePermission,
  builtInWherePermission,
  childId,
  effectiveValue,
  evaluateChild,
  evaluateFeature,
  evaluatePermission,
  permissionsForChild,
  permissionsForFeature,
  resetConnectionPermissionsForTesting,
  toStoredPermissionValues,
  type PermissionFacts,
  type PermissionRegistryDeps,
} from "./permissions.js";
import type { getFeature, RegisteredFeature } from "./registry.js";

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../permissions.js", () => ({ meetsMinimumRole: vi.fn() }));

function feature(overrides: Partial<RegisteredFeature> = {}): RegisteredFeature {
  return {
    id: "google:calendar-edit",
    provider: "google",
    ownerPlugin: "google",
    key: "calendar-edit",
    label: "Calendar editing",
    scopes: ["calendar.events"],
    defaultWhere: ["dm", "group", "channel"],
    defaultMinRole: "member",
    ...overrides,
  };
}

function facts(overrides: Partial<PermissionFacts> = {}): PermissionFacts {
  return {
    requesterId: "U1",
    role: "member",
    conversation: "dm",
    channelId: null,
    addressed: true,
    ...overrides,
  };
}

describe("connection permissions", () => {
  let getFeatureMock: ReturnType<typeof vi.fn<typeof getFeature>>;
  let deps: PermissionRegistryDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    resetConnectionPermissionsForTesting();
    vi.mocked(meetsMinimumRole).mockReturnValue(true);
    const features = new Map([
      ["google:calendar-edit", feature()],
      [
        "google:docs",
        feature({ id: "google:docs", key: "docs", label: "Docs", defaultMinRole: "dev" }),
      ],
      [
        "acme:workspace",
        feature({ id: "acme:workspace", provider: "acme", key: "workspace", label: "Workspace" }),
      ],
    ]);
    getFeatureMock = vi.fn<typeof getFeature>((id) => features.get(id));
    deps = { getFeature: getFeatureMock };
  });

  describe("permissionsForFeature", () => {
    it("returns exactly the Where and Minimum role permissions", () => {
      expect(permissionsForFeature("google:docs", deps)).toEqual([
        {
          id: "google:docs/where",
          label: "Where it can be used",
          type: "conversation",
          defaultValue: ["dm", "group", "channel"],
        },
        {
          id: "google:docs/minRole",
          label: "Minimum role",
          type: "role",
          defaultValue: "dev",
        },
      ]);
      expect(getFeatureMock).toHaveBeenCalledWith("google:docs");
    });

    it("returns no permissions for an unregistered feature", () => {
      expect(permissionsForFeature("google:nope", deps)).toEqual([]);
    });
  });

  describe("Where value parsing", () => {
    it("parses a list of places", () => {
      expect(whereValueZod.parse(["dm", "channel", "scheduled"])).toEqual([
        "dm",
        "channel",
        "scheduled",
      ]);
    });

    it("forces dm in", () => {
      expect(whereValueZod.parse(["channel"])).toEqual(["dm", "channel"]);
      expect(whereValueZod.parse([])).toEqual(["dm"]);
    });

    it("dedupes", () => {
      expect(whereValueZod.parse(["group", "dm", "group"])).toEqual(["dm", "group"]);
    });

    it.each([["private"], [["anywhere"]], [true]])("refuses %j", (value) => {
      expect(whereValueZod.safeParse(value).success).toBe(false);
    });
  });

  describe("effectiveValue", () => {
    it("uses the default when nothing is stored", () => {
      expect(effectiveValue(builtInWherePermission(feature()), undefined)).toEqual([
        "dm",
        "group",
        "channel",
      ]);
    });

    it("uses a valid stored Where value, with dm forced in", () => {
      expect(effectiveValue(builtInWherePermission(feature()), ["scheduled"])).toEqual([
        "dm",
        "scheduled",
      ]);
    });

    it("falls back to the default on an old string Where value and warns once", () => {
      const where = builtInWherePermission(feature());
      expect(effectiveValue(where, "private")).toEqual(["dm", "group", "channel"]);
      expect(effectiveValue(where, "private")).toEqual(["dm", "group", "channel"]);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          '[connections] Ignoring stored value of permission "google:calendar-edit/where"',
        ),
      );
    });

    it("falls back to the default on an invalid Minimum role and warns", () => {
      const minRole = builtInMinRolePermission(feature({ defaultMinRole: "dev" }));
      expect(effectiveValue(minRole, "system")).toBe("dev");
      expect(effectiveValue(minRole, "wizard")).toBe("dev");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          '[connections] Ignoring stored value of permission "google:calendar-edit/minRole"',
        ),
      );
    });
  });

  describe("Where evaluator", () => {
    const kinds: ConversationKind[] = ["dm", "group", "channel", "none"];
    const lists: WherePlace[][] = [
      ["dm"],
      ["dm", "group"],
      ["dm", "channel"],
      ["dm", "group", "channel"],
      ["dm", "group", "channel", "scheduled"],
    ];
    const cases = lists.flatMap((places) =>
      kinds.map((kind) => [places, kind, kind !== "none" && places.includes(kind)] as const),
    );

    it.each(cases)("%j in %s → allowed %s", (places, kind, expected) => {
      const where = builtInWherePermission(feature());
      const verdict = evaluatePermission(where, places, facts({ conversation: kind }), "Cal");
      expect(verdict.allowed).toBe(expected);
    });

    it.each([
      [["dm"], "channel", "Cal only works in a DM with Clack."],
      [["dm", "channel"], "group", "Cal is not available in group DMs."],
      [["dm", "group"], "channel", "Cal is not available in channels."],
      [["dm", "group", "channel"], "none", "Cal is not available in this kind of run."],
    ] as const)("denies %j in %s with a reason", (places, kind, reason) => {
      const where = builtInWherePermission(feature());
      expect(evaluatePermission(where, [...places], facts({ conversation: kind }), "Cal")).toEqual({
        allowed: false,
        reason,
      });
    });

    it("allows a scheduled run only with the scheduled place", () => {
      const where = builtInWherePermission(feature());
      const scheduled = facts({ conversation: "none", scheduled: true });
      expect(evaluatePermission(where, ["dm", "scheduled"], scheduled, "Cal")).toEqual({
        allowed: true,
      });
      expect(evaluatePermission(where, ["dm"], scheduled, "Cal")).toEqual({
        allowed: false,
        reason: "Cal is not available in scheduled jobs.",
      });
    });

    it("ignores Group DMs and Channels for a scheduled run", () => {
      const where = builtInWherePermission(feature());
      const scheduledInChannel = facts({ conversation: "channel", scheduled: true });
      expect(
        evaluatePermission(where, ["dm", "group", "channel"], scheduledInChannel, "Cal").allowed,
      ).toBe(false);
      expect(evaluatePermission(where, ["dm", "scheduled"], scheduledInChannel, "Cal")).toEqual({
        allowed: true,
      });
    });

    it("denies and warns on a value that isn't a Where list", () => {
      const where = builtInWherePermission(feature());
      expect(evaluatePermission(where, "anywhere", facts(), "Cal")).toEqual({ allowed: false });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          '[connections] Permission "google:calendar-edit/where" has an invalid value',
        ),
      );
    });
  });

  describe("Minimum role evaluator", () => {
    it("allows when meetsMinimumRole says so", () => {
      const minRole = builtInMinRolePermission(feature());
      const verdict = evaluatePermission(minRole, "admin", facts({ role: "dev" }), "Cal");
      expect(meetsMinimumRole).toHaveBeenCalledWith("dev", "admin");
      expect(verdict).toEqual({ allowed: true });
    });

    it("denies when meetsMinimumRole says no", () => {
      vi.mocked(meetsMinimumRole).mockReturnValue(false);
      const minRole = builtInMinRolePermission(feature());
      const verdict = evaluatePermission(minRole, "admin", facts({ role: "dev" }), "Cal");
      expect(meetsMinimumRole).toHaveBeenCalledWith("dev", "admin");
      expect(verdict).toEqual({ allowed: false, reason: "Cal is limited to admin and above." });
    });
  });

  describe("evaluateFeature", () => {
    it("allows an unregistered feature", () => {
      expect(evaluateFeature("google:nope", facts(), {}, deps)).toEqual({ allowed: true });
    });

    it("allows when both permissions allow", () => {
      expect(evaluateFeature("google:calendar-edit", facts(), {}, deps)).toEqual({
        allowed: true,
      });
    });

    it("denies a role below the minimum with the Minimum role permission id", () => {
      vi.mocked(meetsMinimumRole).mockReturnValue(false);
      const stored = { "google:calendar-edit/minRole": "dev" };
      expect(evaluateFeature("google:calendar-edit", facts(), stored, deps)).toEqual({
        allowed: false,
        permissionId: "google:calendar-edit/minRole",
        reason: "Calendar editing is limited to dev and above.",
      });
      expect(meetsMinimumRole).toHaveBeenCalledWith("member", "dev");
    });

    it("stops at Where before Minimum role", () => {
      vi.mocked(meetsMinimumRole).mockReturnValue(false);
      const stored = { "google:calendar-edit/where": ["dm"] };
      expect(
        evaluateFeature("google:calendar-edit", facts({ conversation: "channel" }), stored, deps),
      ).toEqual({
        allowed: false,
        permissionId: "google:calendar-edit/where",
        reason: "Calendar editing only works in a DM with Clack.",
      });
      expect(meetsMinimumRole).not.toHaveBeenCalled();
    });

    it("uses the feature's default Minimum role when none is stored", () => {
      vi.mocked(meetsMinimumRole).mockReturnValue(false);
      expect(evaluateFeature("google:docs", facts(), {}, deps)).toMatchObject({
        allowed: false,
        permissionId: "google:docs/minRole",
      });
      expect(meetsMinimumRole).toHaveBeenCalledWith("member", "dev");
    });
  });

  describe("child permissions", () => {
    const accounts = { key: "accounts", label: "Accounts" };

    it("matches the parent when no child value is stored", () => {
      expect(
        evaluateChild("acme:workspace", accounts, facts({ conversation: "channel" }), {}, deps),
      ).toEqual({ allowed: true });
      expect(
        evaluateChild(
          "acme:workspace",
          accounts,
          facts({ conversation: "none", scheduled: true }),
          {},
          deps,
        ),
      ).toEqual({
        allowed: false,
        permissionId: "acme:workspace#accounts/where",
        reason: "Accounts is not available in scheduled jobs.",
      });
    });

    it("lets a stored child value override the parent", () => {
      const stored = { "acme:workspace#accounts/where": ["scheduled"] };
      const scheduled = facts({ conversation: "none", scheduled: true });
      expect(evaluateChild("acme:workspace", accounts, scheduled, stored, deps)).toEqual({
        allowed: true,
      });
      expect(evaluateFeature("acme:workspace", scheduled, stored, deps)).toMatchObject({
        allowed: false,
        permissionId: "acme:workspace/where",
      });
    });

    it("follows a parent change when no child value is stored", () => {
      vi.mocked(meetsMinimumRole).mockImplementation((role, min) => role === min);
      const stored = { "acme:workspace/minRole": "dev" };
      expect(
        evaluateChild("acme:workspace", accounts, facts({ role: "member" }), stored, deps),
      ).toEqual({
        allowed: false,
        permissionId: "acme:workspace#accounts/minRole",
        reason: "Accounts is limited to dev and above.",
      });
      expect(
        evaluateChild("acme:workspace", accounts, facts({ role: "dev" }), stored, deps),
      ).toEqual({ allowed: true });
      expect(meetsMinimumRole).toHaveBeenCalledWith("member", "dev");
    });

    it("warns on an invalid stored child value and uses the parent's effective value", () => {
      const stored = {
        "acme:workspace/minRole": "dev",
        "acme:workspace#health/minRole": "superuser",
      };
      evaluateChild("acme:workspace", { key: "health", label: "Health" }, facts(), stored, deps);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          '[connections] Ignoring stored value of permission "acme:workspace#health/minRole"',
        ),
      );
      expect(meetsMinimumRole).toHaveBeenCalledWith("member", "dev");
    });

    it("builds child ids from childId", () => {
      expect(childId("acme:workspace", "users")).toBe("acme:workspace#users");
      expect(
        permissionsForChild("acme:workspace", "users", {}, deps).map((permission) => permission.id),
      ).toEqual(["acme:workspace#users/where", "acme:workspace#users/minRole"]);
    });

    it("returns no permissions and allows for an unregistered feature", () => {
      expect(permissionsForChild("acme:nope", "users", {}, deps)).toEqual([]);
      expect(evaluateChild("acme:nope", accounts, facts(), {}, deps)).toEqual({ allowed: true });
    });
  });

  describe("toStoredPermissionValues", () => {
    it("keeps string and string-array values and drops every other shape", () => {
      expect(
        toStoredPermissionValues({
          "google:docs/minRole": { value: "dev" },
          "google:docs/where": { value: ["dm", "channel"] },
          "google:number": { value: 3 },
          "google:object": { value: { minRole: "dev" } },
          "google:missing": {},
        }),
      ).toEqual({
        "google:docs/minRole": "dev",
        "google:docs/where": ["dm", "channel"],
      });
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledWith(
        '[connections] Ignoring stored value of permission "google:number": not a permission value; using its default',
      );
    });

    it("warns once for the same dropped value", () => {
      toStoredPermissionValues({ "google:number": { value: 3 } });
      toStoredPermissionValues({ "google:number": { value: 3 } });
      expect(logger.warn).toHaveBeenCalledTimes(1);
    });
  });
});
