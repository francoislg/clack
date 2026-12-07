import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { selectConversation } from "../claude/privateConversations.js";
import type { CronJob } from "../cronJobs.js";
import { executeDynamicJob, type CronSchedulerDeps } from "../cronScheduler.js";
import { getRole } from "../roles.js";
import type { ProcessMessageParams } from "../slack/handlers/core.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import {
  connectionToolVerdict,
  resolveTurnConnections,
  type TurnConnectionAccess,
  type TurnConnectionDeps,
} from "../tools/pluginConnectionGate.js";
import { withTurnContext } from "../tools/server.js";
import {
  lookupCallContext,
  resetCallContextsForTesting,
  type CallContextEntry,
} from "./callContext.js";
import { connectionServerFeatureIds, registryForTurn } from "./mcpServers.js";
import { createPermissionStore, type PermissionStore } from "./permissionStore.js";
import { evaluateChild, evaluateFeature } from "./permissions.js";
import { getFeature } from "./registry.js";
import {
  ACME_FEATURE as FEATURE,
  ACME_PLUGIN as ACME,
  ACME_REGISTRY as REGISTRY,
  ACME_SERVER as SERVER,
  ACME_VERDICT_DEPS as VERDICT_DEPS,
  acmeGrant,
  resetAcmeConnection,
  setUpAcmeConnection,
  storeDepsIn,
} from "./testAcmeConnection.js";

// The real cron dispatch, registry, permissions, permission store (over a temp directory),
// mcp.json parsing, gate, call contexts and conversation selection decide. Slack, the roles file
// and the provider's grant store are faked at their boundaries.

vi.mock("../roles.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../roles.js")>()),
  getRole: vi.fn(),
}));

const CREATOR = "UCREATOR";
const CLICKER = "UCLICKER";
const CREATOR_GRANT = acmeGrant(CREATOR, "creator@example.com");
const CLICKER_GRANT = acmeGrant(CLICKER, "clicker@example.com");

function job(): CronJob {
  return {
    id: "job-1",
    cronExpression: "0 9 * * *",
    prompt: "Summarize my docs",
    channel: "C1",
    createdBy: CREATOR,
    createdAt: "2026-01-01T00:00:00.000Z",
    enabled: true,
    timezone: "UTC",
  };
}

describe("scheduled runs use the job creator's connection end to end", () => {
  let dir: string;
  let store: PermissionStore;
  let gateDeps: TurnConnectionDeps;
  let client: MockSlackClient;
  let processMessage: ReturnType<typeof vi.fn<CronSchedulerDeps["processMessage"]>>;
  let cronDeps: CronSchedulerDeps;

  beforeEach(async () => {
    resetAcmeConnection();
    resetCallContextsForTesting();
    dir = await mkdtemp(join(tmpdir(), "clack-scheduled-connections-"));
    await setUpAcmeConnection(dir);

    store = createPermissionStore(storeDepsIn(dir));
    await store.saveChanges([{ id: `${FEATURE}/where`, value: ["dm", "scheduled"] }], "U_ADMIN");

    vi.mocked(getRole).mockImplementation(async (userId) =>
      userId === CREATOR ? "member" : "admin",
    );
    client = createSlackClientMock();
    gateDeps = {
      getChannelInfo: vi.fn<TurnConnectionDeps["getChannelInfo"]>(async (_client, channelId) => ({
        id: channelId,
        name: "general",
      })),
      getConnection: vi.fn<TurnConnectionDeps["getConnection"]>(async (userId) =>
        userId === CREATOR ? CREATOR_GRANT : userId === CLICKER ? CLICKER_GRANT : null,
      ),
      getFeature,
      connectionsEnabled: () => true,
      connectionServerFeatureIds,
      evaluateFeature,
      evaluateChild,
      getFeatureChildren: async () => [],
      loadPermissionValues: store.load,
    };
    processMessage = vi.fn<CronSchedulerDeps["processMessage"]>(async () => ({
      success: true,
      answer: "",
    }));
    cronDeps = {
      processMessage,
      findSessionByMessage: vi.fn<CronSchedulerDeps["findSessionByMessage"]>(async () => null),
      markJobStarted: vi.fn<CronSchedulerDeps["markJobStarted"]>(async () => {}),
      updateJobRunStatus: vi.fn<CronSchedulerDeps["updateJobRunStatus"]>(async () => {}),
      deleteJob: vi.fn<CronSchedulerDeps["deleteJob"]>(async () => true),
      notifyCreatorOfError: vi.fn<CronSchedulerDeps["notifyCreatorOfError"]>(async () => {}),
      getCronFireGate: vi.fn<CronSchedulerDeps["getCronFireGate"]>(() => undefined),
    };
  });

  afterEach(async () => {
    resetAcmeConnection();
    resetCallContextsForTesting();
    await rm(dir, { recursive: true, force: true });
  });

  /** The dispatched params' turn, resolved through the real gate the way `processMessage` does. */
  async function dispatchedTurn(): Promise<{
    params: ProcessMessageParams;
    access: TurnConnectionAccess;
  }> {
    const [params] = processMessage.mock.calls[0]!;
    const access = await resolveTurnConnections(
      {
        userId: params.userId,
        role: params.roleOverride ?? (await getRole(params.userId)),
        channelId: params.channelId,
        slackClient: client,
        addressed: false,
        accessGrants: params.accessGrants ?? [],
        ...(params.scheduledOwner && { scheduledOwner: params.scheduledOwner }),
      },
      [ACME],
      gateDeps,
    );
    return { params, access };
  }

  async function toolContext(access: TurnConnectionAccess): Promise<CallContextEntry | undefined> {
    const seen: Array<CallContextEntry | undefined> = [];
    const searchDocs = tool("search_docs", "search", { q: z.string() }, async (_args, extra) => {
      seen.push(lookupCallContext(extra));
      return { content: [{ type: "text" as const, text: "ok" }] };
    });
    const wrapped = withTurnContext(searchDocs, { access, pluginName: "acme", feature: FEATURE });
    await wrapped.handler({ q: "x" }, {});
    return seen[0];
  }

  it.each([
    ["a scheduled fire uses the creator's grant", undefined, CREATOR, CLICKER],
    [
      "a run-now by another user uses the clicker's grant",
      { actor: { userId: CLICKER, role: "admin" as const } },
      CLICKER,
      CREATOR,
    ],
  ])("%s", async (_label, override, owner, other) => {
    await executeDynamicJob(job(), client, cronDeps, undefined, override);
    const { access } = await dispatchedTurn();

    expect(access.connectionUserId).toBe(owner);
    expect(access.scheduled).toBe(true);
    expect(access.usableFeatures.has(FEATURE)).toBe(true);
    expect(gateDeps.getConnection).toHaveBeenCalledWith(owner, "acme");
    expect(gateDeps.getConnection).not.toHaveBeenCalledWith(other, "acme");
    expect(connectionToolVerdict(FEATURE, access, VERDICT_DEPS)).toEqual({ kind: "register" });
    expect(Object.keys(registryForTurn(REGISTRY, access.usableFeatures)).sort()).toEqual([
      SERVER,
      "other",
    ]);
    expect(await toolContext(access)).toEqual(
      expect.objectContaining({ requesterId: owner, conversation: "none", scheduled: true }),
    );
    expect(
      selectConversation(
        {},
        access.connectionUserId,
        access.usableFeatures.size > 0,
        access.addressed || access.scheduled,
      ),
    ).toEqual({ kind: "private", ownerId: owner, fork: false });
  });

  it("leaves the feature out, with a note and no stub, when Scheduled jobs is not ticked", async () => {
    await store.saveChanges([{ id: `${FEATURE}/where`, value: ["dm"] }], "U_ADMIN");

    await executeDynamicJob(job(), client, cronDeps, undefined, {
      actor: { userId: CLICKER, role: "admin" },
    });
    const { access } = await dispatchedTurn();

    expect(access.usableFeatures.has(FEATURE)).toBe(false);
    expect(access.featureStatus.get(FEATURE)).toBe("not_permitted");
    expect(connectionToolVerdict(FEATURE, access, VERDICT_DEPS)).toEqual({
      kind: "absent",
      note: "Acme docs (Acme) works when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack).",
    });
    expect(Object.keys(registryForTurn(REGISTRY, access.usableFeatures))).toEqual(["other"]);
    expect(
      selectConversation(
        { sdkSessionId: "shared-1" },
        access.connectionUserId,
        access.usableFeatures.size > 0,
        access.addressed || access.scheduled,
      ),
    ).toEqual({ kind: "shared", resumeId: "shared-1", fork: false });
  });
});
