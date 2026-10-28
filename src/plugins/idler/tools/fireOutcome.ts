import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { errorResult, textResult } from "../../../plugins-sdk/sdk.js";
import { loadConfig } from "../config.js";
import { recordAsyncTriggered, recordEmptyFire } from "../breaker.js";
import { isWorkable, loadLedger } from "../ledger.js";

export function createRecordFireOutcomeTool(sdk: ClackSdk) {
  return tool(
    "record_fire_outcome",
    "Record how this work fire ended, for the night circuit breaker. Use outcome 'empty' only when list_top_ideas returned no unit (call once, immediately before ending via skip_response); it is refused while workable units exist. Use outcome 'groomed' when the selected unit needs a person and you marked it blocked (upsert_idea blocked: true) before ending the fire. Use outcome 'async-triggered' with an asyncKey (e.g. 'owner/repo#123') when the fire only posted an '@claude review this' trigger whose result you will read on a later fire — this keeps the breaker from tripping while your own overnight output is still pending. Do NOT call this on a productive fire (one that advanced a unit) — those reset the breaker automatically.",
    {
      outcome: z
        .enum(["empty", "async-triggered", "groomed"])
        .describe(
          "'empty' = no fresh work this fire; 'async-triggered' = posted a review trigger, output pending; 'groomed' = the selected unit needs a person: it was marked blocked (stage human) and the fire ended.",
        ),
      asyncKey: z
        .string()
        .optional()
        .describe(
          "Stable trigger identity (e.g. 'owner/repo#123'). REQUIRED with 'async-triggered', omit for 'empty' and 'groomed'.",
        ),
    },
    async (args) => {
      const config = await loadConfig(sdk);
      if (args.outcome === "async-triggered") {
        if (!args.asyncKey) {
          return errorResult("asyncKey is required when outcome is 'async-triggered'");
        }
        const state = await recordAsyncTriggered(sdk, config.workHours, new Date(), args.asyncKey);
        return textResult({ ok: true, outcome: args.outcome, pendingAsync: state.pendingAsync });
      }
      if (args.outcome === "groomed") {
        if (args.asyncKey) {
          return errorResult("asyncKey must not be supplied when outcome is 'groomed'");
        }
        return textResult({ ok: true, outcome: "groomed" });
      }
      if (args.asyncKey) {
        return errorResult("asyncKey must not be supplied when outcome is 'empty'");
      }
      const workable = (await loadLedger(sdk)).filter(isWorkable).length;
      if (workable > 0) {
        return errorResult(
          `outcome 'empty' refused: ${workable} workable unit(s) are open. Advance the first unit list_top_ideas returns, or groom it (upsert_idea blocked: true, then outcome 'groomed').`,
        );
      }
      const state = await recordEmptyFire(sdk, config.workHours, new Date());
      return textResult({
        ok: true,
        outcome: args.outcome,
        consecutiveEmpty: state.consecutiveEmpty,
      });
    },
  );
}
