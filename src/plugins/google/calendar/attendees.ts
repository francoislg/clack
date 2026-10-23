import type { ClackSdk } from "../../../plugins-sdk/sdk.js";

export type AttendeeResolution =
  | { ok: true; emails: string[] }
  | { ok: false; unresolved: string[] };

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const MENTION_PATTERN = /^<@([A-Z0-9]+)(?:\|[^>]*)?>$/;
const USER_ID_PATTERN = /^[UW][A-Z0-9]{2,}$/;

type Resolved = { input: string; email: string | null };

function slackUserId(input: string): string | null {
  const id = MENTION_PATTERN.exec(input)?.[1] ?? input;
  return USER_ID_PATTERN.test(id) ? id : null;
}

async function lookupEmail(
  sdk: Pick<ClackSdk, "getSlackClient">,
  userId: string,
): Promise<string | null> {
  const client = sdk.getSlackClient();
  if (!client) return null;
  try {
    const response = await client.users.info({ user: userId });
    const email = response.user?.profile?.email;
    return email ? email.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function resolveOne(sdk: Pick<ClackSdk, "getSlackClient">, raw: string): Promise<Resolved> {
  const input = raw.trim();
  if (EMAIL_PATTERN.test(input)) return { input, email: input.toLowerCase() };
  const userId = slackUserId(input);
  if (!userId) return { input, email: null };
  return { input, email: await lookupEmail(sdk, userId) };
}

/** Resolve attendees given as emails or Slack users (id or mention) to email addresses. */
export async function resolveAttendees(
  sdk: Pick<ClackSdk, "getSlackClient">,
  inputs: readonly string[],
): Promise<AttendeeResolution> {
  const resolved = await Promise.all(inputs.map((input) => resolveOne(sdk, input)));
  const unresolved = resolved.filter((r) => r.email === null).map((r) => r.input);
  if (unresolved.length > 0) return { ok: false, unresolved };
  const emails = [...new Set(resolved.map((r) => r.email).filter((e) => e !== null))];
  return { ok: true, emails };
}
