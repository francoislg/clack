#!/usr/bin/env node
/**
 * Simple CLI to test Claude with the current configuration.
 * Uses the same askClaude function as the Slack bot.
 *
 * Usage:
 *   npm run ask "Your question here"
 *   npm run ask "Can you test the Sentry MCP?"
 *   npm run ask --session <session-id> "Follow-up question"
 */

import { config as dotenvConfig } from "dotenv";
import { join } from "path";
import { loadConfig } from "../src/config.js";
import { askClaude } from "../src/claude/index.js";
import { getSession } from "../src/sessions.js";
import type { SessionContext } from "../src/sessions.js";
import { relocateLegacyCredentials } from "../src/credentialRelocation.js";
import { getAuthDirSync, initSecureDir } from "../src/secureDir.js";

async function loadEnvironment(): Promise<void> {
  dotenvConfig({ path: join(process.cwd(), ".env") });
  await relocateLegacyCredentials();
  await initSecureDir();
  dotenvConfig({ path: join(getAuthDirSync(), ".env") });
}

function parseArgs(): { sessionId?: string; prompt: string } {
  const args = process.argv.slice(2);
  let sessionId: string | undefined;
  let promptArgs: string[] = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--session" && args[i + 1]) {
      sessionId = args[i + 1];
      i++; // Skip the next arg
    } else {
      promptArgs.push(args[i]);
    }
  }

  return {
    sessionId,
    prompt: promptArgs.join(" "),
  };
}

async function main(): Promise<void> {
  await loadEnvironment();
  const { sessionId, prompt } = parseArgs();

  if (!prompt) {
    console.error("Usage:");
    console.error('  npm run ask "Your question here"');
    console.error('  npm run ask --session <session-id> "Follow-up question"');
    process.exit(1);
  }

  // Load config (required by askClaude)
  try {
    loadConfig();
  } catch (error) {
    console.error("Failed to load config:", error);
    process.exit(1);
  }

  let session: SessionContext;

  if (sessionId) {
    // Load existing session
    const existingSession = await getSession(sessionId);
    if (!existingSession) {
      console.error(`Session not found: ${sessionId}`);
      process.exit(1);
    }
    // Append the new prompt as a thread reply on the unified log.
    const ts = Date.now();
    existingSession.messages = [
      ...(existingSession.messages ?? []),
      { role: "user", source: "reply", text: prompt, ts },
    ];
    session = existingSession;
    console.log(`\n📂 Using session: ${sessionId}\n`);
  } else {
    // Create a minimal DM-shaped session context; the prompt lives on the trigger.
    const now = Date.now();
    session = {
      sessionId: `cli-${now}`,
      channelId: "CLI",
      messageTs: now.toString(),
      threadTs: now.toString(),
      userId: "cli-user",
      trigger: {
        type: "directMessages",
        userId: "cli-user",
        messageTs: now.toString(),
        messageText: prompt,
      },
      triggerType: "directMessages",
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: now,
      createdAt: now,
    };
  }

  console.log("🤖 Asking Claude...\n");
  console.log(`📝 Prompt: ${prompt}\n`);
  console.log("---\n");

  const run = await askClaude(session);
  const response = await run.futureResponse;

  console.log("---\n");

  if (response.success) {
    console.log("💬 Response:\n");
    console.log(response.answer);
  } else {
    console.error("❌ Error:", response.error);
    process.exit(1);
  }

  console.log();
}

main();
