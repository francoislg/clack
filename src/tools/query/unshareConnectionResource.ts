import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { getLoadedPlugins } from "../../plugins-core/state.js";
import { removeSessionConnectionGrant } from "../../sessions.js";
import type { AccessGrant } from "../../accessGrants.js";

export interface UnshareConnectionResourceDeps {
  getLoadedPlugins: typeof getLoadedPlugins;
  removeSessionConnectionGrant: typeof removeSessionConnectionGrant;
}

const defaultDeps: UnshareConnectionResourceDeps = {
  getLoadedPlugins,
  removeSessionConnectionGrant,
};

type ConnectionGrant = Extract<AccessGrant, { kind: "connectionResource" }>;

function connectionGrants(ctx: QueryToolContext): ConnectionGrant[] {
  return (ctx.session.accessGrants ?? []).filter(
    (grant): grant is ConnectionGrant => grant.kind === "connectionResource",
  );
}

function describeGrants(grants: readonly ConnectionGrant[]): string {
  return grants.length > 0
    ? grants.map((grant) => `${grant.feature} ${grant.id}`).join(", ")
    : "none";
}

/** Whether the turn's requester granted at least one connection resource in this session. */
export function shouldRegisterUnshareTool(ctx: QueryToolContext): boolean {
  const requesterId = ctx.connectionAccess?.connectionUserId ?? null;
  if (requesterId === null) return false;
  return connectionGrants(ctx).some((grant) => grant.grantedBy === requesterId);
}

interface ShareCandidate {
  feature: string;
  id: string;
}

/** The (feature, id) pairs the user's resource text could name, deduped. */
function resolveShareCandidates(
  raw: string,
  grants: readonly ConnectionGrant[],
  requesterId: string,
  plugins: ReturnType<UnshareConnectionResourceDeps["getLoadedPlugins"]>["results"],
): ShareCandidate[] {
  const candidates = new Map<string, ShareCandidate>();
  const addCandidate = (feature: string, id: string) => {
    candidates.set(`${feature}\u0000${id}`, { feature, id });
  };
  for (const grant of grants) {
    if (grant.grantedBy === requesterId) addCandidate(grant.feature, raw);
  }
  for (const plugin of plugins) {
    for (const registered of plugin.tools) {
      const share = registered.requiresConnection?.shareInThread;
      if (!registered.requiresConnection || !share) continue;
      const id = share.resourceId(raw);
      if (id !== null) addCandidate(registered.requiresConnection.feature, id);
    }
  }
  return [...candidates.values()];
}

/** Remove the session grants matching the candidates, as the requester. */
async function removeMatchingCandidates(
  deps: UnshareConnectionResourceDeps,
  sessionId: string,
  requesterId: string,
  candidates: readonly ShareCandidate[],
  grants: readonly ConnectionGrant[],
): Promise<{ unshared: ShareCandidate[]; notGrantor: boolean }> {
  const unshared: ShareCandidate[] = [];
  let notGrantor = false;
  for (const candidate of candidates) {
    const matches = grants.some(
      (grant) => grant.feature === candidate.feature && grant.id === candidate.id,
    );
    if (!matches) continue;
    const outcome = await deps.removeSessionConnectionGrant(
      sessionId,
      candidate.feature,
      candidate.id,
      requesterId,
    );
    if (outcome === "removed") unshared.push(candidate);
    else if (outcome === "not_grantor") notGrantor = true;
  }
  return { unshared, notGrantor };
}

export function createUnshareConnectionResourceTool(
  ctx: QueryToolContext,
  deps: UnshareConnectionResourceDeps = defaultDeps,
) {
  const requesterGrants = connectionGrants(ctx).filter(
    (grant) => grant.grantedBy === ctx.connectionAccess?.connectionUserId,
  );
  return tool(
    "unshare_connection_resource",
    `Stop sharing, in this thread, a connected-account resource you shared earlier (for example a Google Doc you asked Clack to read). After this, other people's turns in the thread can no longer have Clack re-read it with your account. Resources you shared here: ${describeGrants(requesterGrants)}.`,
    {
      resource: z
        .string()
        .describe("The resource to stop sharing: its link or id, as you gave it when it was read"),
    },
    async (args) => {
      const requesterId = ctx.connectionAccess?.connectionUserId ?? null;
      if (requesterId === null) {
        return errorResult("This turn has no requesting user, so nothing can be unshared.");
      }
      const grants = connectionGrants(ctx);
      const candidates = resolveShareCandidates(
        args.resource,
        grants,
        requesterId,
        deps.getLoadedPlugins().results,
      );
      const { unshared, notGrantor } = await removeMatchingCandidates(
        deps,
        ctx.session.sessionId,
        requesterId,
        candidates,
        grants,
      );

      if (unshared.length > 0) return textResult({ unshared });
      if (notGrantor) {
        return errorResult("Only the person who shared this resource can stop sharing it.");
      }
      return errorResult(
        `No resource shared in this thread matches that. Shared here: ${describeGrants(grants)}.`,
      );
    },
  );
}
