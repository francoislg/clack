import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { meetsMinimumRole } from "../permissions.js";
import { stub } from "../testStubs.js";
import { WHERE_VALUES, type ConversationKind, type WhereValue } from "./gate.js";
import {
  builtInWherePermission,
  clearPluginPermissions,
  effectiveValue,
  evaluateFeature,
  evaluatePermission,
  permissionsForFeature,
  registerConnectionPermission,
  resetConnectionPermissionsForTesting,
  toStoredPermissionValues,
  type ConnectionPermissionSpec,
  type PermissionEvaluator,
  type PermissionFacts,
  type PermissionRegistryDeps,
  type RegisteredPermission,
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
    defaultWhere: "anywhere",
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

function booleanSpec(
  evaluate: PermissionEvaluator<boolean>,
): Extract<ConnectionPermissionSpec, { type: "boolean" }> {
  return {
    type: "boolean",
    key: "external",
    label: "External guests",
    features: ["calendar-edit"],
    default: false,
    evaluate,
  };
}

const roleSpec: ConnectionPermissionSpec = {
  type: "role",
  key: "min-role",
  label: "Min role",
  features: ["calendar-edit"],
  default: "dev",
};

const selectSpec: Extract<ConnectionPermissionSpec, { type: "select" }> = {
  type: "select",
  key: "mode",
  label: "Mode",
  features: ["calendar-edit"],
  options: [
    { value: "a", label: "A" },
    { value: "b", label: "B" },
  ],
  default: "a",
  evaluate: () => ({ allowed: true }),
};

describe("connection permissions", () => {
  let getFeatureMock: ReturnType<typeof vi.fn<typeof getFeature>>;
  let deps: PermissionRegistryDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    resetConnectionPermissionsForTesting();
    const features = new Map([
      ["google:calendar-edit", feature()],
      ["google:docs", feature({ id: "google:docs", key: "docs", label: "Docs" })],
      ["other:docs", feature({ id: "other:docs", ownerPlugin: "other", key: "docs" })],
    ]);
    getFeatureMock = vi.fn<typeof getFeature>((id) => features.get(id));
    deps = { getFeature: getFeatureMock };
  });

  function registeredSecond(spec: ConnectionPermissionSpec): RegisteredPermission {
    expect(registerConnectionPermission("google", spec, deps)).toEqual({ ok: true });
    const permission = permissionsForFeature("google:calendar-edit", deps)[1];
    if (!permission) throw new Error("permission not registered");
    return permission;
  }

  describe("registration refusals", () => {
    it("refuses a feature the plugin hasn't registered", () => {
      const result = registerConnectionPermission(
        "google",
        { ...roleSpec, features: ["sheets"] },
        deps,
      );
      const error = 'feature "sheets" is not registered by plugin "google"';
      expect(result).toEqual({ ok: false, error });
      expect(getFeatureMock).toHaveBeenCalledWith("google:sheets");
      expect(logger.warn).toHaveBeenCalledWith(
        `[connections] Refused connection permission "min-role" from plugin "google": ${error}`,
      );
    });

    it("refuses a duplicate key", () => {
      expect(registerConnectionPermission("google", roleSpec, deps)).toEqual({ ok: true });
      expect(registerConnectionPermission("google", roleSpec, deps)).toEqual({
        ok: false,
        error: 'permission "min-role" is already registered',
      });
    });

    it("refuses a select default that isn't an option", () => {
      const result = registerConnectionPermission("google", { ...selectSpec, default: "z" }, deps);
      expect(result.ok === false && result.error).toContain("default must be one of the options");
    });

    it("refuses an empty features list", () => {
      expect(registerConnectionPermission("google", { ...roleSpec, features: [] }, deps).ok).toBe(
        false,
      );
    });

    it("refuses a select without an evaluator", () => {
      const { evaluate: _evaluate, ...withoutEvaluate } = selectSpec;
      const result = registerConnectionPermission(
        "google",
        stub<ConnectionPermissionSpec>(withoutEvaluate),
        deps,
      );
      expect(result.ok).toBe(false);
    });

    it("refuses a boolean without an evaluator", () => {
      const { evaluate: _evaluate, ...withoutEvaluate } = booleanSpec(() => ({ allowed: true }));
      const result = registerConnectionPermission(
        "google",
        stub<ConnectionPermissionSpec>(withoutEvaluate),
        deps,
      );
      expect(result.ok).toBe(false);
    });

    it("refuses a bad key", () => {
      const result = registerConnectionPermission("google", { ...roleSpec, key: "Min Role" }, deps);
      expect(result.ok === false && result.error).toContain("must match ^[a-z0-9-]+$");
    });
  });

  it("returns a permission over two features for both", () => {
    registerConnectionPermission(
      "google",
      { ...roleSpec, features: ["calendar-edit", "docs"] },
      deps,
    );
    expect(permissionsForFeature("google:calendar-edit", deps).map((p) => p.id)).toEqual([
      "google:calendar-edit/where",
      "google:min-role",
    ]);
    expect(permissionsForFeature("google:docs", deps).map((p) => p.id)).toEqual([
      "google:docs/where",
      "google:min-role",
    ]);
  });

  it("registers a plugin conversation permission evaluated like the built-in Where", () => {
    const permission = registeredSecond({
      type: "conversation",
      key: "extra-where",
      label: "Extra where",
      features: ["calendar-edit"],
      default: "dm",
    });
    expect(permission).toMatchObject({ id: "google:extra-where", defaultValue: "dm" });
    expect(evaluatePermission(permission, "dm", facts({ conversation: "channel" }), "Cal")).toEqual(
      { allowed: false, reason: "Cal only works in a DM with Clack." },
    );
  });

  it("returns no permissions for an unregistered feature", () => {
    expect(permissionsForFeature("google:nope", deps)).toEqual([]);
  });

  it("builds the built-in Where permission from the feature's defaultWhere", () => {
    expect(builtInWherePermission(feature({ defaultWhere: "private" }))).toEqual({
      id: "google:calendar-edit/where",
      builtIn: true,
      ownerPlugin: "google",
      label: "Where it can be used",
      featureIds: ["google:calendar-edit"],
      type: "conversation",
      defaultValue: "private",
    });
  });

  it("clearPluginPermissions removes only that plugin's permissions", () => {
    const spec = { ...roleSpec, features: ["docs"] };
    registerConnectionPermission("google", spec, deps);
    registerConnectionPermission("other", spec, deps);

    clearPluginPermissions("google");

    expect(permissionsForFeature("google:docs", deps).map((p) => p.id)).toEqual([
      "google:docs/where",
    ]);
    expect(permissionsForFeature("other:docs", deps).map((p) => p.id)).toEqual([
      "other:docs/where",
      "other:min-role",
    ]);
  });

  describe("effectiveValue", () => {
    it("uses the default when nothing is stored", () => {
      expect(effectiveValue(registeredSecond(selectSpec), undefined)).toBe("a");
    });

    it("uses a valid stored value", () => {
      expect(effectiveValue(registeredSecond(selectSpec), "b")).toBe("b");
    });

    it("falls back to the default on an invalid stored value and warns once", () => {
      const permission = registeredSecond(selectSpec);
      expect(effectiveValue(permission, "z")).toBe("a");
      expect(effectiveValue(permission, "z")).toBe("a");
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('[connections] Ignoring stored value of permission "google:mode"'),
      );
    });
  });

  describe("conversation evaluator", () => {
    const kinds: ConversationKind[] = ["dm", "group", "channel", "none"];
    const allowedKinds: { [K in WhereValue]: ConversationKind[] } = {
      dm: ["dm"],
      private: ["dm", "group"],
      anywhere: ["dm", "group", "channel"],
    };
    const cases = WHERE_VALUES.flatMap((value) =>
      kinds.map((kind) => [value, kind, allowedKinds[value].includes(kind)] as const),
    );

    it.each(cases)("%s in %s → allowed %s", (value, kind, expected) => {
      const where = builtInWherePermission(feature());
      const verdict = evaluatePermission(where, value, facts({ conversation: kind }), "Cal");
      expect(verdict.allowed).toBe(expected);
    });

    it.each([
      ["dm", "channel", "Cal only works in a DM with Clack."],
      ["private", "channel", "Cal only works in DMs and group DMs with Clack."],
      ["anywhere", "none", "Cal is not available in this kind of run."],
    ] as const)("denies %s in %s with a reason", (value, kind, reason) => {
      const where = builtInWherePermission(feature());
      expect(evaluatePermission(where, value, facts({ conversation: kind }), "Cal")).toEqual({
        allowed: false,
        reason,
      });
    });
  });

  describe("role evaluator", () => {
    it("allows when meetsMinimumRole says so", () => {
      vi.mocked(meetsMinimumRole).mockReturnValue(true);
      const permission = registeredSecond(roleSpec);
      const verdict = evaluatePermission(permission, "admin", facts({ role: "dev" }), "Cal");
      expect(meetsMinimumRole).toHaveBeenCalledWith("dev", "admin");
      expect(verdict).toEqual({ allowed: true });
    });

    it("denies when meetsMinimumRole says no", () => {
      vi.mocked(meetsMinimumRole).mockReturnValue(false);
      const permission = registeredSecond(roleSpec);
      const verdict = evaluatePermission(permission, "admin", facts({ role: "dev" }), "Cal");
      expect(meetsMinimumRole).toHaveBeenCalledWith("dev", "admin");
      expect(verdict).toEqual({ allowed: false, reason: "Cal is limited to admin and above." });
    });
  });

  describe("channels evaluator", () => {
    const channelsSpec: ConnectionPermissionSpec = {
      type: "channels",
      key: "channels",
      label: "Channels",
      features: ["calendar-edit"],
      default: [],
    };

    it("allows a listed channel", () => {
      const channelFacts = facts({ conversation: "channel", channelId: "C1" });
      expect(
        evaluatePermission(registeredSecond(channelsSpec), ["C1"], channelFacts, "Cal"),
      ).toEqual({ allowed: true });
    });

    it("denies another channel", () => {
      const channelFacts = facts({ conversation: "channel", channelId: "C2" });
      expect(
        evaluatePermission(registeredSecond(channelsSpec), ["C1"], channelFacts, "Cal"),
      ).toEqual({ allowed: false, reason: "Cal is not enabled in this channel." });
    });

    it.each(["dm", "group"] as const)("allows a %s", (kind) => {
      const turn = facts({ conversation: kind, channelId: "D1" });
      expect(evaluatePermission(registeredSecond(channelsSpec), [], turn, "Cal")).toEqual({
        allowed: true,
      });
    });

    it("denies a run with no conversation", () => {
      const turn = facts({ conversation: "none", channelId: null });
      expect(evaluatePermission(registeredSecond(channelsSpec), ["C1"], turn, "Cal")).toEqual({
        allowed: false,
        reason: "Cal is not available in this kind of run.",
      });
    });
  });

  describe("plugin evaluators", () => {
    it("allows when the evaluator allows", () => {
      const evaluate = vi.fn<PermissionEvaluator<boolean>>(() => ({ allowed: true }));
      const turn = facts();
      const permission = registeredSecond(booleanSpec(evaluate));
      expect(evaluatePermission(permission, true, turn, "Cal")).toEqual({ allowed: true });
      expect(evaluate).toHaveBeenCalledWith(true, turn, undefined);
    });

    it("passes a denial reason through evaluateFeature", () => {
      registeredSecond(booleanSpec(() => ({ allowed: false, reason: "Nope." })));
      expect(evaluateFeature("google:calendar-edit", facts(), {}, deps)).toEqual({
        allowed: false,
        permissionId: "google:external",
        reason: "Nope.",
      });
    });

    it("denies and warns when the evaluator throws", () => {
      const permission = registeredSecond(
        booleanSpec(() => {
          throw new Error("boom");
        }),
      );
      expect(evaluatePermission(permission, true, facts(), "Cal")).toEqual({ allowed: false });
      expect(logger.warn).toHaveBeenCalledWith(
        '[connections] Permission "google:external" evaluator failed: boom',
      );
    });

    it("denies an async evaluator and absorbs its rejection", async () => {
      const rejection = Promise.reject(new Error("late boom"));
      const permission: RegisteredPermission = {
        ...registeredSecond(booleanSpec(() => ({ allowed: true }))),
        evaluate: () => rejection,
      };
      expect(evaluatePermission(permission, true, facts(), "Cal")).toEqual({ allowed: false });
      expect(logger.warn).toHaveBeenCalledWith(
        '[connections] Permission "google:external" evaluator failed: returned a promise; it must be synchronous',
      );
      await expect(rejection).rejects.toThrow("late boom");
    });

    it("denies when the evaluator returns garbage", () => {
      const permission: RegisteredPermission = {
        ...registeredSecond(booleanSpec(() => ({ allowed: true }))),
        evaluate: () => ({ allowed: "yes" }),
      };
      expect(evaluatePermission(permission, true, facts(), "Cal")).toEqual({ allowed: false });
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('[connections] Permission "google:external" evaluator failed:'),
      );
    });
  });

  describe("evaluateFeature", () => {
    it("allows an unregistered feature", () => {
      expect(evaluateFeature("google:nope", facts(), {}, deps)).toEqual({ allowed: true });
    });

    it("returns the first denying permission with the fallback reason", () => {
      registeredSecond(booleanSpec(() => ({ allowed: false })));
      expect(evaluateFeature("google:calendar-edit", facts(), {}, deps)).toEqual({
        allowed: false,
        permissionId: "google:external",
        reason: "Calendar editing is not available here (External guests).",
      });
    });

    it("stops at the built-in Where before plugin permissions", () => {
      const evaluate = vi.fn<PermissionEvaluator<boolean>>(() => ({ allowed: false }));
      registeredSecond(booleanSpec(evaluate));
      const stored = { "google:calendar-edit/where": "dm" };
      expect(
        evaluateFeature("google:calendar-edit", facts({ conversation: "channel" }), stored, deps),
      ).toEqual({
        allowed: false,
        permissionId: "google:calendar-edit/where",
        reason: "Calendar editing only works in a DM with Clack.",
      });
      expect(evaluate).not.toHaveBeenCalled();
    });

    it("allows when every permission allows", () => {
      registeredSecond(booleanSpec(() => ({ allowed: true })));
      expect(evaluateFeature("google:calendar-edit", facts(), {}, deps)).toEqual({
        allowed: true,
      });
    });
  });

  describe("toStoredPermissionValues", () => {
    it("keeps string, boolean and string-array values and drops every other shape", () => {
      expect(
        toStoredPermissionValues({
          "google:min-role": { value: "dev" },
          "google:flag": { value: true },
          "google:channels": { value: ["C1", "C2"] },
          "google:number": { value: 3 },
          "google:object": { value: { minRole: "dev" } },
          "google:missing": {},
        }),
      ).toEqual({
        "google:min-role": "dev",
        "google:flag": true,
        "google:channels": ["C1", "C2"],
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
