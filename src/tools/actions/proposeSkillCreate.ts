import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import type { IntentStore } from "../server.js";
import { textResult, errorResult } from "../helpers.js";
import { canCreateUserSkill } from "../../permissions.js";
import {
  validateSlug as defaultValidateSlug,
  validateDescription as defaultValidateDescription,
  validateBody as defaultValidateBody,
  userSkillExists as defaultUserSkillExists,
  resolveMaxBodyChars,
  SKILL_BODY_WRITING_GUIDANCE,
  SKILL_DESCRIPTION_WRITING_GUIDANCE,
} from "../../userSkills.js";

export interface ProposeSkillCreateDeps {
  validateSlug: typeof defaultValidateSlug;
  validateDescription: typeof defaultValidateDescription;
  validateBody: typeof defaultValidateBody;
  userSkillExists: typeof defaultUserSkillExists;
}

export const defaultProposeSkillCreateDeps: ProposeSkillCreateDeps = {
  validateSlug: defaultValidateSlug,
  validateDescription: defaultValidateDescription,
  validateBody: defaultValidateBody,
  userSkillExists: defaultUserSkillExists,
};

export function createProposeSkillCreateTool(
  ctx: QueryToolContext,
  intentStore: IntentStore,
  deps: ProposeSkillCreateDeps = defaultProposeSkillCreateDeps,
) {
  return tool(
    "propose_skill_create",
    "Propose a new user-created skill (member+). Stages the intent and returns a ref ID to embed in a submit_response action with type 'skill_create'. The skill is NOT created until the user confirms (or until you pair the action with `auto: true`). For 'create a skill that...' requests, set `auto: true` so it applies immediately.",
    {
      name: z
        .string()
        .describe(
          "Slug: lowercase a-z, digits, hyphens. 1-64 chars. No leading/trailing/double hyphens.",
        ),
      description: z
        .string()
        .describe(
          `When-to-use trigger description (1-1024 chars). ${SKILL_DESCRIPTION_WRITING_GUIDANCE}`,
        ),
      body: z
        .string()
        .describe(
          `The full SKILL.md body (markdown). Loaded on demand by Claude. ${SKILL_BODY_WRITING_GUIDANCE}`,
        ),
    },
    async (args) => {
      if (!ctx.config.userSkills?.enabled) {
        return errorResult("User-created skills are not enabled in this installation.");
      }
      if (!canCreateUserSkill(ctx.role)) {
        return errorResult("You do not have permission to create skills.");
      }

      const slugCheck = deps.validateSlug(args.name);
      if (!slugCheck.ok) return errorResult(`Invalid skill name: ${slugCheck.reason}`);

      const descCheck = deps.validateDescription(args.description);
      if (!descCheck.ok) return errorResult(`Invalid description: ${descCheck.reason}`);

      const bodyCheck = deps.validateBody(args.body, resolveMaxBodyChars(ctx.config));
      if (!bodyCheck.ok) return errorResult(bodyCheck.reason);

      if (deps.userSkillExists(args.name)) {
        return errorResult(
          `A skill named '${args.name}' already exists. Use propose_skill_update to modify it, or choose a different name.`,
        );
      }

      const ref = intentStore.stage({
        type: "skill_create",
        slug: args.name,
        description: args.description.trim(),
        body: args.body,
        ownerUserId: ctx.userId,
      });

      return textResult({
        ref,
        slug: args.name,
        applied: false,
        instruction:
          "STAGED — the skill has NOT been written yet. Embed this ref in a submit_response action of type 'skill_create'. Pair with `auto: true` to apply immediately (recommended for 'create a skill that...' requests where the user just asked for the create). Otherwise the user must click 'Apply'.",
      });
    },
  );
}
