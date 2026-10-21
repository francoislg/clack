import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnerNoticeDeps } from "../slack/ownerDm.js";

vi.mock("../slack/ownerDm.js", () => ({
  defaultOwnerNoticeDeps: { queueOwnerNotice: vi.fn(), flushOwnerNotices: vi.fn() },
}));

const VALID = randomBytes(32).toString("base64");

/** The module holds a once-per-process flag, so each test loads a fresh copy. */
async function load(): Promise<typeof import("./secretsKey.js")> {
  vi.resetModules();
  return import("./secretsKey.js");
}

describe("readSecretsKey", () => {
  it("returns the 32-byte key", async () => {
    const { readSecretsKey } = await load();
    expect(readSecretsKey({ CLACK_SECRETS_KEY: VALID })).toEqual(Buffer.from(VALID, "base64"));
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["too short", randomBytes(16).toString("base64")],
    ["too long", randomBytes(48).toString("base64")],
    ["not base64", "not base64 at all!!"],
  ])("returns null when %s", async (_label, value) => {
    const { readSecretsKey, connectionsEnabled } = await load();
    expect(readSecretsKey({ CLACK_SECRETS_KEY: value })).toBeNull();
    expect(connectionsEnabled({ CLACK_SECRETS_KEY: value })).toBe(false);
  });

  it("reports enabled for a valid key", async () => {
    const { connectionsEnabled } = await load();
    expect(connectionsEnabled({ CLACK_SECRETS_KEY: VALID })).toBe(true);
  });
});

describe("reportMissingSecretsKey", () => {
  let queueOwnerNotice: ReturnType<typeof vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>>;
  let flushOwnerNotices: ReturnType<typeof vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>>;

  beforeEach(() => {
    queueOwnerNotice = vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>();
    flushOwnerNotices = vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>().mockResolvedValue();
  });

  it("queues one owner notice naming the variable when a provider is registered", async () => {
    const { reportMissingSecretsKey } = await load();
    const deps = { hasProviders: () => true, env: {}, queueOwnerNotice, flushOwnerNotices };

    expect(reportMissingSecretsKey(deps)).toBe(true);
    expect(reportMissingSecretsKey(deps)).toBe(false);

    expect(queueOwnerNotice).toHaveBeenCalledTimes(1);
    expect(queueOwnerNotice).toHaveBeenCalledWith(
      {
        titleKey: "connections.key_missing.dm_title",
        entryKey: "connections.key_missing.dm_entry",
        footerKey: "connections.key_missing.dm_footer",
      },
      { variable: "CLACK_SECRETS_KEY" },
      "CLACK_SECRETS_KEY",
    );
    expect(flushOwnerNotices).toHaveBeenCalledTimes(1);
  });

  it("stays silent when no provider is registered", async () => {
    const { reportMissingSecretsKey } = await load();
    const reported = reportMissingSecretsKey({
      hasProviders: () => false,
      env: {},
      queueOwnerNotice,
      flushOwnerNotices,
    });
    expect(reported).toBe(false);
    expect(queueOwnerNotice).not.toHaveBeenCalled();
  });

  it("stays silent when the key is valid", async () => {
    const { reportMissingSecretsKey } = await load();
    const reported = reportMissingSecretsKey({
      hasProviders: () => true,
      env: { CLACK_SECRETS_KEY: VALID },
      queueOwnerNotice,
      flushOwnerNotices,
    });
    expect(reported).toBe(false);
    expect(queueOwnerNotice).not.toHaveBeenCalled();
  });
});
