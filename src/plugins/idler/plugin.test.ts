import { describe, it, beforeEach, afterEach, expect, vi, type Mock } from "vitest";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { idlerPlugin } from "./index.js";
import { DEFAULT_CONFIG, saveConfig } from "./config.js";
import type { IdlerConfig } from "./types.js";
import type {
  ClackSdkDeps,
  CronJob,
  CreateCronJobParams,
  UpdateCronJobParams,
} from "../../plugins-sdk/sdk.js";

interface FakeStore {
  jobs: CronJob[];
  createCalls: CreateCronJobParams[];
}

function makeFakeStore(): FakeStore {
  return { jobs: [], createCalls: [] };
}

function makeFakeStoreDeps(store: FakeStore) {
  let nextId = 1;
  return {
    findByPluginOwner: async (ownerKey: string): Promise<CronJob[]> =>
      store.jobs.filter((j) => j.plugin === ownerKey && j.pluginManaged === true),
    createJob: async (params: CreateCronJobParams): Promise<CronJob> => {
      store.createCalls.push(params);
      const job: CronJob = {
        id: `job-${nextId++}`,
        cronExpression: params.cronExpression,
        ...(params.channel !== undefined ? { channel: params.channel } : {}),
        prompt: params.prompt,
        createdBy: params.createdBy,
        createdAt: new Date().toISOString(),
        enabled: true,
        timezone: params.timezone,
        ...(params.systemActor ? { systemActor: params.systemActor } : {}),
        ...(params.plugin ? { plugin: params.plugin } : {}),
        ...(params.pluginManaged ? { pluginManaged: true } : {}),
        ...(params.specKey ? { specKey: params.specKey } : {}),
        ...(params.submitResponseMode ? { submitResponseMode: params.submitResponseMode } : {}),
        ...(params.silent ? { silent: true } : {}),
      };
      store.jobs.push(job);
      return job;
    },
    updateJob: async (_id: string, _params: UpdateCronJobParams): Promise<CronJob | null> => null,
    deleteJob: async (_id: string): Promise<boolean> => true,
  };
}

function byKey(store: FakeStore, specKey: string): CreateCronJobParams | undefined {
  return store.createCalls.find((c) => c.specKey === specKey);
}

const WORK_HOURS = { start: 18, end: 9, tz: "UTC", days: [1, 2, 3, 4, 5] };

function operationalConfig(reporting: IdlerConfig["reporting"]): IdlerConfig {
  return {
    ...DEFAULT_CONFIG,
    enabled: true,
    workHours: WORK_HOURS,
    repoAllowlist: ["my-repo"],
    reporting,
  };
}

describe("idler plugin reconcile", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-plugin-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function buildSdk(store: FakeStore, capabilities = { crons: true }) {
    return createTestClackSdk("idler", tempDir, {
      capabilities,
      ...makeFakeStoreDeps(store),
      registerCronFireGate,
      registerChangeOutcomeListener,
    });
  }

  let registerCronFireGate: Mock<NonNullable<ClackSdkDeps["registerCronFireGate"]>>;
  let registerChangeOutcomeListener: Mock<
    NonNullable<ClackSdkDeps["registerChangeOutcomeListener"]>
  >;
  beforeEach(() => {
    registerCronFireGate = vi.fn();
    registerChangeOutcomeListener = vi.fn();
  });

  it("registers the fire gates and the change-outcome listener once at init", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(
      sdk,
      operationalConfig({ channel: "C123", tickUpdates: "optional", summary: true }),
    );
    await idlerPlugin(sdk);

    expect(registerCronFireGate).toHaveBeenCalledTimes(3);
    expect(registerCronFireGate).toHaveBeenCalledWith("idler", "work", expect.any(Function));
    expect(registerCronFireGate).toHaveBeenCalledWith("idler", "work-late", expect.any(Function));
    expect(registerCronFireGate).toHaveBeenCalledWith("idler", "sync-light", expect.any(Function));
    expect(registerChangeOutcomeListener).toHaveBeenCalledTimes(1);
    expect(registerChangeOutcomeListener).toHaveBeenCalledWith("idler", expect.any(Function));
  });

  it("reconciles NO specs when dormant (no reporting channel)", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(sdk, operationalConfig({ tickUpdates: "none", summary: true }));
    await idlerPlugin(sdk);
    assert.equal(store.createCalls.length, 0);
  });

  it("none + summary: work spec is silent, summary spec present", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(
      sdk,
      operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
    );
    await idlerPlugin(sdk);

    const work = byKey(store, "work");
    assert.ok(work, "work spec must be reconciled");
    assert.equal(work.channel, "C123");
    assert.equal(work.silent, true);
    assert.ok(byKey(store, "summary"), "summary spec must be reconciled when summary: true");
  });

  it("optional + summary off: work spec NOT silent, no summary spec", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(
      sdk,
      operationalConfig({ channel: "C123", tickUpdates: "optional", summary: false }),
    );
    await idlerPlugin(sdk);

    const work = byKey(store, "work");
    assert.ok(work);
    assert.equal(work.silent, undefined);
    assert.equal(byKey(store, "summary"), undefined, "no summary spec when summary: false");
  });

  it("work cron minute field derives from workEveryMinutes; hour/day fields unchanged", async () => {
    const store30 = makeFakeStore();
    const sdk30 = buildSdk(store30).sdk;
    await saveConfig(
      sdk30,
      operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
    );
    await idlerPlugin(sdk30);
    const work30 = byKey(store30, "work");
    assert.ok(work30);
    assert.ok(
      work30.cronExpression.startsWith("*/30 "),
      `default cadence must yield */30, got ${work30.cronExpression}`,
    );

    const store15 = makeFakeStore();
    const sdk15 = buildSdk(store15).sdk;
    await saveConfig(sdk15, {
      ...operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
      workEveryMinutes: 15,
    });
    await idlerPlugin(sdk15);
    const work15 = byKey(store15, "work");
    assert.ok(work15);
    assert.ok(
      work15.cronExpression.startsWith("*/15 "),
      `configured cadence must yield */15, got ${work15.cronExpression}`,
    );

    const afterMinuteField = (expr: string) => expr.slice(expr.indexOf(" "));
    assert.equal(
      afterMinuteField(work15.cronExpression),
      afterMinuteField(work30.cronExpression),
      "only the minute field changes; hour/day fields stay put",
    );
  });

  it("reconciles six specs: deep sync (anchor, maintenance), discovery sync, light sync, work, late work, summary", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(
      sdk,
      operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
    );
    await idlerPlugin(sdk);

    const deep = byKey(store, "sync");
    assert.ok(deep, "deep sync spec must be reconciled under specKey 'sync'");
    assert.equal(deep.cronExpression, "45 17 * * 1,2,3,4,5");
    assert.equal(deep.submitResponseMode, "skipped");
    assert.equal(deep.channel, undefined, "deep sync is channelless");
    assert.deepEqual(deep.attachedTopics, ["clack:history", "idler:ledger"]);
    assert.ok(
      deep.prompt.includes("a separate discovery fire scans the sources"),
      "split-layout deep spec carries the maintenance prompt",
    );
    assert.ok(
      !deep.prompt.includes("Sourcing instructions"),
      "maintenance prompt omits the fetch-instructions doc",
    );

    const discovery = byKey(store, "sync-discovery");
    assert.ok(discovery, "discovery spec must be reconciled under specKey 'sync-discovery'");
    assert.equal(discovery.cronExpression, "45 15 * * 1,2,3,4,5");
    assert.equal(discovery.submitResponseMode, "skipped");
    assert.equal(discovery.channel, undefined, "discovery sync is channelless");
    assert.deepEqual(discovery.attachedTopics, ["clack:history", "idler:ledger"]);
    assert.ok(
      discovery.prompt.includes("DISCOVERY SYNC FIRE"),
      "discovery spec carries the discovery prompt",
    );
    assert.ok(
      discovery.prompt.includes("Sourcing instructions"),
      "discovery spec carries the fetch-instructions doc",
    );

    const light = byKey(store, "sync-light");
    assert.ok(light, "light sync spec must be reconciled under specKey 'sync-light'");
    assert.equal(
      light.cronExpression,
      "45 9,11,13 * * 1,2,3,4,5",
      "light excludes both the anchor and discovery hours",
    );
    assert.equal(light.submitResponseMode, "skipped");
    assert.equal(light.channel, undefined, "light sync is channelless");
    assert.deepEqual(light.attachedTopics, ["clack:history", "idler:ledger"]);

    const work = byKey(store, "work");
    assert.ok(work, "work spec present");
    assert.equal(work.cronExpression, "*/30 18-23 * * 1,2,3,4,5");
    assert.deepEqual(work.attachedTopics, ["idler:ledger"]);
    const workLate = byKey(store, "work-late");
    assert.ok(workLate, "the overnight window's after-midnight hours get their own spec");
    assert.equal(workLate.cronExpression, "*/30 0-8 * * 2,3,4,5,6");
    assert.deepEqual(
      { ...workLate, specKey: "work", cronExpression: "" },
      {
        ...work,
        cronExpression: "",
      },
    );
    assert.deepEqual(byKey(store, "summary")?.attachedTopics, [
      "response-rendering",
      "idler:ledger",
    ]);
    assert.equal(work.role, "dev", "work spec runs at the dev tier for propose_change");
    assert.equal(deep.role, "dev", "deep sync runs at the dev tier for find_pull_requests");
    assert.equal(byKey(store, "sync-discovery")?.role, "dev", "discovery inspects own PRs");
    for (const key of ["sync-light", "summary"]) {
      assert.equal(byKey(store, key)?.role, undefined, `${key} spec leaves role unset`);
    }
    assert.ok(byKey(store, "summary"), "summary spec present");
    assert.equal(store.createCalls.length, 6);
  });

  it("registers the ledger cron group, the management group and the behavior plugin instruction", async () => {
    const store = makeFakeStore();
    const { sdk, harvest } = buildSdk(store);
    await idlerPlugin(sdk);
    const result = harvest();

    const ledger = result.mcpServers.find((s) => s.key === "ledger");
    assert.ok(ledger, "ledger group must be registered");
    assert.equal(ledger.fullName, "idler:ledger");
    assert.equal(ledger.kind, "cron");
    const management = result.mcpServers.find((s) => s.key === "management");
    assert.ok(management, "management group must be registered");
    assert.equal(management.kind, "onDemand");

    const ledgerTools = result.tools
      .filter((t) => t.serverKey === "ledger")
      .map((t) => t.name)
      .sort();
    assert.deepEqual(ledgerTools, [
      "clear_activity",
      "find_code_channel",
      "list_followed_code_channels",
      "list_top_ideas",
      "read_activity",
      "record_activity",
      "record_fire_outcome",
      "reprioritize_idea",
      "upsert_idea",
    ]);

    const codeChannels = result.mcpServers.find((s) => s.key === "code-channels");
    assert.ok(codeChannels, "code-channels group must be registered");
    assert.equal(codeChannels.fullName, "idler:code-channels");
    assert.equal(codeChannels.kind, "onDemand");
    const codeChannelsTools = result.tools
      .filter((t) => t.serverKey === "code-channels")
      .map((t) => t.name);
    assert.deepEqual(codeChannelsTools, ["night_shift"]);

    const behavior = result.instructions.find(
      (i) => i.filename === "topics/idler/idler__behavior.md",
    );
    assert.ok(behavior, "behavior plugin instruction must be registered");
    assert.equal(behavior.role, "dev");
    const manage = result.instructions.find(
      (i) => i.filename === "topics/idler+management/idler__manage.md",
    );
    assert.ok(manage, "management instruction must be bound to the management group");
    assert.equal(manage.role, "admin");
  });

  it("every spec loads the ledger group through toolGroups and carries no idler topic", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    const reconcileSpy = vi.spyOn(sdk, "reconcileCronJobs");
    await saveConfig(
      sdk,
      operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
    );
    await idlerPlugin(sdk);

    expect(reconcileSpy).toHaveBeenCalledTimes(1);
    const specs = reconcileSpy.mock.calls[0][1];
    assert.equal(specs.length, 6);
    for (const spec of specs) {
      assert.equal(spec.toolGroups?.length, 1, `${spec.specKey} names one tool group`);
      assert.equal(spec.toolGroups[0].fullName, "idler:ledger");
      assert.equal(spec.toolGroups[0].kind, "cron");
      assert.ok(
        !(spec.attachedTopics ?? []).includes("idler"),
        `${spec.specKey} must not attach an idler topic`,
      );
    }
  });

  it("cadence 1 fires light sync every hour except anchor and discovery", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(sdk, {
      ...operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
      syncEveryHours: 1,
    });
    await idlerPlugin(sdk);

    assert.equal(byKey(store, "sync-discovery")?.cronExpression, "45 16 * * 1,2,3,4,5");
    const light = byKey(store, "sync-light");
    assert.ok(light);
    assert.equal(light.cronExpression, "45 9-15 * * 1,2,3,4,5");
  });

  it("single-hour sync window falls back to the combined deep spec (no light, no discovery)", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(sdk, {
      ...operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
      syncHours: { start: 8, end: 9, tz: "UTC", days: [1, 2, 3, 4, 5] },
    });
    await idlerPlugin(sdk);

    const deep = byKey(store, "sync");
    assert.ok(deep, "deep sync spec present");
    assert.equal(deep.cronExpression, "45 8 * * 1,2,3,4,5");
    assert.equal(deep.role, "dev", "fallback deep spec also runs at the dev tier");
    assert.ok(
      deep.prompt.includes("External discovery") && deep.prompt.includes("Sourcing instructions"),
      "fallback deep spec carries the combined prompt incl. fetch instructions",
    );
    assert.equal(byKey(store, "sync-light"), undefined, "no light sync for a single-hour window");
    assert.equal(
      byKey(store, "sync-discovery"),
      undefined,
      "no discovery for a single-hour window",
    );
    assert.equal(store.createCalls.length, 4);
  });

  it("all sync specs inherit the explicit sync window's timezone", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(sdk, {
      ...operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
      syncHours: { start: 9, end: 18, tz: "Europe/London", days: [1, 2, 3, 4, 5] },
    });
    await idlerPlugin(sdk);

    assert.equal(byKey(store, "sync")?.timezone, "Europe/London");
    assert.equal(byKey(store, "sync-discovery")?.timezone, "Europe/London");
    assert.equal(byKey(store, "sync-light")?.timezone, "Europe/London");
  });

  it("reconciles no sync specs when the work window covers every hour", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(sdk, {
      ...operationalConfig({ channel: "C123", tickUpdates: "none", summary: true }),
      workHours: { start: 0, end: 24, tz: "UTC", days: [1, 2, 3, 4, 5] },
    });
    await idlerPlugin(sdk);

    assert.equal(byKey(store, "sync"), undefined, "no deep sync when there is no complement");
    assert.equal(
      byKey(store, "sync-light"),
      undefined,
      "no light sync when there is no complement",
    );
    assert.equal(
      byKey(store, "sync-discovery"),
      undefined,
      "no discovery sync when there is no complement",
    );
    assert.ok(byKey(store, "work"), "work spec still present");
    assert.equal(store.createCalls.length, 2, "only work + summary");
  });

  it("fully silent (none + summary off): work spec silent, no summary spec", async () => {
    const store = makeFakeStore();
    const { sdk } = buildSdk(store);
    await saveConfig(
      sdk,
      operationalConfig({ channel: "C123", tickUpdates: "none", summary: false }),
    );
    await idlerPlugin(sdk);

    const work = byKey(store, "work");
    assert.ok(work);
    assert.equal(work.silent, true);
    assert.equal(byKey(store, "summary"), undefined);
  });
});
