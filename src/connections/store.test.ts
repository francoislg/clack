import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import {
  connectionKey,
  deleteConnection,
  getConnection,
  listAllConnections,
  listConnections,
  markConnectionExpired,
  onGrantChanged,
  setConnectionFeatures,
  setConnectionStoreDeps,
  updateConnectionSecret,
  upsertConnection,
  type ConnectionGrant,
  type ConnectionStoreDeps,
} from "./store.js";

vi.mock("../secureDir.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../secureDir.js")>()),
  getSecureDirSync: vi.fn(() => "/secure"),
}));

const SECRETS_DIR = join("/secure", "secrets");
const PATH = join(SECRETS_DIR, "connections.json");

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** An entry as it sits on disk, where any context string may appear. */

interface StoredFile {
  entries: { [key: string]: ConnectionGrant };
}

function grant(overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
  return {
    userId: "U1",
    provider: "google",
    account: "u1@example.com",
    scopes: ["openid"],
    features: ["google:calendar"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-10-01T00:00:00.000Z",
    secret: { iv: "aXY=", ciphertext: "Y3Q=", tag: "dGFn" },
    ...overrides,
  };
}

describe("connection store", () => {
  let readFile: ReturnType<typeof vi.fn<ConnectionStoreDeps["readFile"]>>;
  let writeFile: ReturnType<typeof vi.fn<ConnectionStoreDeps["writeFile"]>>;
  let mkdir: ReturnType<typeof vi.fn<ConnectionStoreDeps["mkdir"]>>;
  let fileExists: ReturnType<typeof vi.fn<ConnectionStoreDeps["fileExists"]>>;

  function seed(entries: StoredFile["entries"]): void {
    fileExists.mockResolvedValue(true);
    readFile.mockResolvedValue(JSON.stringify({ entries }));
  }

  function written(): StoredFile["entries"] {
    const call = writeFile.mock.calls.at(-1);
    if (!call) throw new Error("nothing was written");
    const file: StoredFile = JSON.parse(call[1]);
    return file.entries;
  }

  beforeEach(() => {
    readFile = vi.fn<ConnectionStoreDeps["readFile"]>();
    writeFile = vi.fn<ConnectionStoreDeps["writeFile"]>().mockResolvedValue();
    mkdir = vi.fn<ConnectionStoreDeps["mkdir"]>().mockResolvedValue(undefined);
    fileExists = vi.fn<ConnectionStoreDeps["fileExists"]>().mockResolvedValue(false);
    setConnectionStoreDeps({ readFile, writeFile, mkdir, fileExists });
  });

  it("keys entries by user and provider", () => {
    expect(connectionKey("U1", "google")).toBe("U1|google");
  });

  it("returns null and empty lists when the file does not exist", async () => {
    expect(await getConnection("U1", "google")).toBeNull();
    expect(await listConnections("U1")).toEqual([]);
    expect(await listAllConnections()).toEqual([]);
  });

  it("writes the file 0600 in a 0700 directory", async () => {
    expect(await upsertConnection(grant())).toBe(true);
    expect(mkdir).toHaveBeenCalledWith(SECRETS_DIR, { recursive: true, mode: 0o700 });
    expect(writeFile).toHaveBeenCalledWith(PATH, expect.any(String), { mode: 0o600 });
    expect(written()).toEqual({ "U1|google": grant() });
  });

  it("writes the corrupt-file snapshot 0600 through its own writer", async () => {
    fileExists.mockResolvedValue(true);
    readFile.mockResolvedValue("{ not json");
    expect(await getConnection("U1", "google")).toBeNull();
    expect(writeFile).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`^${escapeRegExp(join(SECRETS_DIR, "connections.corrupt-"))}.*\\.json$`),
      ),
      "{ not json",
      { mode: 0o600 },
    );
    expect(await upsertConnection(grant())).toBe(false);
  });

  it("persists no access-token field", async () => {
    const withToken: ConnectionGrant & { accessToken: string } = {
      ...grant(),
      accessToken: "ya29.secret",
    };
    await upsertConnection(withToken);
    const entry = written()["U1|google"];
    expect(entry).toBeDefined();
    expect(entry).not.toHaveProperty("accessToken");
    expect(Object.keys(entry ?? {}).sort()).toEqual(
      [
        "account",
        "connectedAt",
        "contexts",
        "features",
        "provider",
        "scopes",
        "secret",
        "status",
        "userId",
      ].sort(),
    );
  });

  it("reads one user's grants and every grant", async () => {
    const a = grant();
    const b = grant({ provider: "github" });
    const c = grant({ userId: "U2" });
    seed({ "U1|google": a, "U1|github": b, "U2|google": c });
    expect(await getConnection("U1", "github")).toEqual(b);
    expect(await listConnections("U1")).toEqual([a, b]);
    expect(await listAllConnections()).toEqual([a, b, c]);
  });

  it("replaces an existing grant on upsert", async () => {
    seed({ "U1|google": grant() });
    await upsertConnection(grant({ scopes: ["openid", "calendar"] }));
    expect(written()["U1|google"]?.scopes).toEqual(["openid", "calendar"]);
  });

  it("deletes a grant and reports a missing one", async () => {
    seed({ "U1|google": grant(), "U2|google": grant({ userId: "U2" }) });
    expect(await deleteConnection("U1", "google")).toBe(true);
    expect(Object.keys(written())).toEqual(["U2|google"]);
    writeFile.mockClear();
    expect(await deleteConnection("U1", "google")).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("marks a grant expired", async () => {
    seed({ "U1|google": grant() });
    expect(await markConnectionExpired("U1", "google")).toBe(true);
    expect(written()["U1|google"]?.status).toBe("expired");
    expect(await markConnectionExpired("U9", "google")).toBe(false);
  });

  it("replaces only the features of an active grant", async () => {
    seed({ "U1|google": grant() });
    expect(await setConnectionFeatures("U1", "google", ["google:docs"])).toBe(true);
    expect(written()["U1|google"]).toEqual(grant({ features: ["google:docs"] }));
  });

  it("refuses to set the features of an expired grant", async () => {
    seed({ "U1|google": grant({ status: "expired" }) });
    expect(await setConnectionFeatures("U1", "google", ["google:docs"])).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("refuses to set the features of a missing grant", async () => {
    seed({ "U1|google": grant() });
    expect(await setConnectionFeatures("U9", "google", ["google:docs"])).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("applies concurrent upserts one after another", async () => {
    const a = grant();
    const b = grant({ userId: "U2" });
    expect(await Promise.all([upsertConnection(a), upsertConnection(b)])).toEqual([true, true]);
    expect(written()).toEqual({ "U1|google": a, "U2|google": b });
    expect(await listAllConnections()).toEqual([a, b]);
  });

  it("keeps serializing after a failed mutation", async () => {
    writeFile.mockRejectedValueOnce(new Error("disk full"));
    await expect(upsertConnection(grant())).rejects.toThrow("disk full");
    expect(await upsertConnection(grant({ userId: "U2" }))).toBe(true);
  });

  it("replaces the secret of an existing grant", async () => {
    seed({ "U1|google": grant() });
    const secret = { iv: "bmV3", ciphertext: "bmV3Y3Q=", tag: "bmV3dGFn" };
    expect(await updateConnectionSecret("U1", "google", secret)).toBe(true);
    expect(written()["U1|google"]).toEqual(grant({ secret }));
    writeFile.mockClear();
    expect(await updateConnectionSecret("U9", "google", secret)).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it("reads back a grant stored without an account", async () => {
    const { account: _account, ...withoutAccount } = grant();
    seed({ "U1|google": withoutAccount });
    const read = await getConnection("U1", "google");
    expect(read).toEqual(withoutAccount);
    expect(read).not.toHaveProperty("account");
  });

  it("loads entries with a dm context, several contexts, or none", async () => {
    const withoutContexts: ConnectionGrant = {
      userId: "U3",
      provider: "google",
      account: "u3@example.com",
      scopes: ["openid"],
      features: ["google:calendar"],
      status: "active",
      connectedAt: "2026-10-01T00:00:00.000Z",
      secret: { iv: "aXY=", ciphertext: "Y3Q=", tag: "dGFn" },
    };
    const entries = {
      "U1|google": grant(),
      "U2|google": grant({ userId: "U2", contexts: ["dm", "channel"] }),
      "U3|google": withoutContexts,
    };
    seed(entries);
    expect(await listAllConnections()).toEqual(Object.values(entries));
    expect(writeFile).not.toHaveBeenCalled();
  });

  describe("grant-changed events", () => {
    let emitGrantChanged: ReturnType<typeof vi.fn<(userId: string, provider: string) => void>>;
    let off: () => void;

    beforeEach(() => {
      emitGrantChanged = vi.fn<(userId: string, provider: string) => void>();
      off = onGrantChanged(emitGrantChanged);
    });

    afterEach(() => {
      off();
    });

    it("emits once when an upsert writes", async () => {
      expect(await upsertConnection(grant())).toBe(true);
      expect(emitGrantChanged).toHaveBeenCalledExactlyOnceWith("U1", "google");
    });

    it("does not emit when an upsert is refused by a frozen store", async () => {
      fileExists.mockResolvedValue(true);
      readFile.mockResolvedValue("{ not json");
      expect(await upsertConnection(grant())).toBe(false);
      expect(emitGrantChanged).not.toHaveBeenCalled();
    });

    it("emits once on a delete and not on a missing grant", async () => {
      seed({ "U1|google": grant() });
      expect(await deleteConnection("U1", "google")).toBe(true);
      expect(emitGrantChanged).toHaveBeenCalledExactlyOnceWith("U1", "google");
      emitGrantChanged.mockClear();
      expect(await deleteConnection("U9", "google")).toBe(false);
      expect(emitGrantChanged).not.toHaveBeenCalled();
    });

    it("emits once on an expiry and not on a missing grant", async () => {
      seed({ "U1|google": grant() });
      expect(await markConnectionExpired("U1", "google")).toBe(true);
      expect(emitGrantChanged).toHaveBeenCalledExactlyOnceWith("U1", "google");
      emitGrantChanged.mockClear();
      expect(await markConnectionExpired("U9", "google")).toBe(false);
      expect(emitGrantChanged).not.toHaveBeenCalled();
    });

    it("emits once on a feature change and not on a refused one", async () => {
      seed({ "U1|google": grant(), "U2|google": grant({ userId: "U2", status: "expired" }) });
      expect(await setConnectionFeatures("U1", "google", ["google:docs"])).toBe(true);
      expect(emitGrantChanged).toHaveBeenCalledExactlyOnceWith("U1", "google");
      emitGrantChanged.mockClear();
      expect(await setConnectionFeatures("U2", "google", ["google:docs"])).toBe(false);
      expect(emitGrantChanged).not.toHaveBeenCalled();
    });

    it("does not emit on a secret rotation", async () => {
      seed({ "U1|google": grant() });
      const secret = { iv: "bmV3", ciphertext: "bmV3Y3Q=", tag: "bmV3dGFn" };
      expect(await updateConnectionSecret("U1", "google", secret)).toBe(true);
      expect(emitGrantChanged).not.toHaveBeenCalled();
    });
  });

  describe("onGrantChanged", () => {
    it("calls every listener with the user and provider", async () => {
      const a = vi.fn();
      const b = vi.fn();
      const offA = onGrantChanged(a);
      const offB = onGrantChanged(b);
      await upsertConnection(grant());
      expect(a).toHaveBeenCalledExactlyOnceWith("U1", "google");
      expect(b).toHaveBeenCalledExactlyOnceWith("U1", "google");
      offA();
      offB();
    });

    it("stops calling a listener once unsubscribed", async () => {
      const listener = vi.fn();
      const off = onGrantChanged(listener);
      off();
      await upsertConnection(grant());
      expect(listener).not.toHaveBeenCalled();
    });

    it("logs a throwing listener and still calls the others", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      const failing = vi.fn(() => {
        throw new Error("boom");
      });
      const after = vi.fn();
      const offFailing = onGrantChanged(failing);
      const offAfter = onGrantChanged(after);
      await upsertConnection(grant());
      expect(after).toHaveBeenCalledExactlyOnceWith("U1", "google");
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("boom"));
      offFailing();
      offAfter();
    });
  });
});
