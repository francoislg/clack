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

  it("reads the key from the file named by CLACK_SECRETS_KEY_FILE", async () => {
    const { readSecretsKey } = await load();
    const readFile = vi.fn<(path: string) => string>().mockReturnValue(VALID);
    const key = readSecretsKey({ CLACK_SECRETS_KEY_FILE: "/run/secrets/key" }, readFile);
    expect(readFile).toHaveBeenCalledWith("/run/secrets/key");
    expect(key).toEqual(Buffer.from(VALID, "base64"));
  });

  it("accepts a key file with a trailing newline", async () => {
    const { readSecretsKey } = await load();
    const readFile = vi.fn<(path: string) => string>().mockReturnValue(`${VALID}\n`);
    const key = readSecretsKey({ CLACK_SECRETS_KEY_FILE: "/run/secrets/key" }, readFile);
    expect(key).toEqual(Buffer.from(VALID, "base64"));
  });

  it("returns null when the key file can't be read, even with a valid CLACK_SECRETS_KEY", async () => {
    const { readSecretsKey } = await load();
    const readFile = vi.fn<(path: string) => string>().mockImplementation(() => {
      throw new Error("ENOENT");
    });
    const env = { CLACK_SECRETS_KEY_FILE: "/run/secrets/key", CLACK_SECRETS_KEY: VALID };
    expect(readSecretsKey(env, readFile)).toBeNull();
  });

  it("returns null when the key file holds an invalid key", async () => {
    const { readSecretsKey } = await load();
    const readFile = vi.fn<(path: string) => string>().mockReturnValue("not a key!!");
    expect(readSecretsKey({ CLACK_SECRETS_KEY_FILE: "/run/secrets/key" }, readFile)).toBeNull();
  });

  it("does not read a file when CLACK_SECRETS_KEY_FILE is unset", async () => {
    const { readSecretsKey } = await load();
    const readFile = vi.fn<(path: string) => string>();
    expect(readSecretsKey({ CLACK_SECRETS_KEY: VALID }, readFile)).toEqual(
      Buffer.from(VALID, "base64"),
    );
    expect(readFile).not.toHaveBeenCalled();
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

  it("names CLACK_SECRETS_KEY_FILE when the file variable is set", async () => {
    const { reportMissingSecretsKey } = await load();
    const readFile = vi.fn<(path: string) => string>().mockImplementation(() => {
      throw new Error("ENOENT");
    });
    const reported = reportMissingSecretsKey({
      hasProviders: () => true,
      env: { CLACK_SECRETS_KEY_FILE: "/nonexistent/clack-key" },
      readFile,
      queueOwnerNotice,
      flushOwnerNotices,
    });

    expect(reported).toBe(true);
    expect(readFile).toHaveBeenCalledWith("/nonexistent/clack-key");
    expect(queueOwnerNotice).toHaveBeenCalledWith(
      expect.objectContaining({ entryKey: "connections.key_missing.dm_entry" }),
      { variable: "CLACK_SECRETS_KEY_FILE" },
      "CLACK_SECRETS_KEY",
    );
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
