import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  baselineDatabaseName,
  baselineUserName,
  cloneBaselineInto,
  deleteTypesenseCollections,
  recreateSlotDatabase,
  resetBaselineDatabase,
  resetMysqlSlot,
  resetRedisSlot,
  resetTypesenseSlot,
  slotIdentifier,
  typesenseApiKey,
  type MysqlConnection,
  type RedisConnection,
  type SlotIsolationDeps,
} from "./slotIsolation.js";

function createDeps() {
  const mysql = {
    query: vi.fn<MysqlConnection["query"]>().mockResolvedValue([]),
    end: vi.fn<MysqlConnection["end"]>().mockResolvedValue(undefined),
  };
  const redis = {
    flushAll: vi.fn<RedisConnection["flushAll"]>().mockResolvedValue(undefined),
    close: vi.fn<RedisConnection["close"]>().mockResolvedValue(undefined),
  };
  const deps = {
    connectMysql: vi.fn<SlotIsolationDeps["connectMysql"]>().mockResolvedValue(mysql),
    connectRedis: vi.fn<SlotIsolationDeps["connectRedis"]>().mockResolvedValue(redis),
    sleep: vi.fn<SlotIsolationDeps["sleep"]>().mockResolvedValue(undefined),
    randomPassword: vi.fn<SlotIsolationDeps["randomPassword"]>().mockReturnValue("pw-1"),
    fetch: vi.fn<typeof fetch>(),
  };
  return { mysql, redis, deps };
}

const MYSQL_OPTS = { host: "db", port: 3306, rootPassword: "rootpw", slot: 3 };
const REDIS_OPTS = { host: "cache", port: 6379 };

describe("slotIdentifier", () => {
  it("builds the identifier from the slot", () => {
    expect(slotIdentifier(1)).toBe("tester_s1");
  });

  it.each([0, -1, 1.5])("rejects %s", (slot) => {
    expect(() => slotIdentifier(slot)).toThrow("Invalid tester slot");
  });
});

describe("resetMysqlSlot", () => {
  let ctx: ReturnType<typeof createDeps>;
  beforeEach(() => {
    ctx = createDeps();
  });

  it("connects as root and runs the reset statements in order", async () => {
    const creds = await resetMysqlSlot(MYSQL_OPTS, ctx.deps);

    expect(ctx.deps.connectMysql).toHaveBeenCalledWith({
      host: "db",
      port: 3306,
      user: "root",
      password: "rootpw",
    });
    expect(ctx.mysql.query.mock.calls).toEqual([
      ["DROP DATABASE IF EXISTS `tester_s3`"],
      ["CREATE DATABASE `tester_s3`"],
      ["CREATE USER IF NOT EXISTS 'tester_s3'@'%' IDENTIFIED BY ?", ["pw-1"]],
      ["ALTER USER 'tester_s3'@'%' IDENTIFIED BY ?", ["pw-1"]],
      ["REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'tester_s3'@'%'"],
      ["GRANT ALL PRIVILEGES ON `tester_s3`.* TO 'tester_s3'@'%'"],
    ]);
    expect(ctx.mysql.end).toHaveBeenCalledOnce();
    expect(creds).toEqual({ database: "tester_s3", user: "tester_s3", password: "pw-1" });
  });

  it("ends the connection when a query rejects", async () => {
    ctx.mysql.query.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("boom"));

    await expect(resetMysqlSlot(MYSQL_OPTS, ctx.deps)).rejects.toThrow("boom");
    expect(ctx.mysql.end).toHaveBeenCalledOnce();
  });

  it("retries a rejected connect after sleeping 1000ms", async () => {
    ctx.deps.connectMysql
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(ctx.mysql);

    await resetMysqlSlot(MYSQL_OPTS, ctx.deps);

    expect(ctx.deps.connectMysql).toHaveBeenCalledTimes(2);
    expect(ctx.deps.sleep).toHaveBeenCalledWith(1000);
    expect(ctx.mysql.query).toHaveBeenCalledTimes(6);
  });

  it("throws naming host:port after 60 failed attempts", async () => {
    ctx.deps.connectMysql.mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(resetMysqlSlot(MYSQL_OPTS, ctx.deps)).rejects.toThrow(/db:3306.*ECONNREFUSED/);
    expect(ctx.deps.connectMysql).toHaveBeenCalledTimes(60);
    expect(ctx.mysql.query).not.toHaveBeenCalled();
  });

  it("fails fast on access denied without retrying", async () => {
    ctx.deps.connectMysql.mockRejectedValue(
      Object.assign(new Error("Access denied for user 'root'"), { code: "ER_ACCESS_DENIED_ERROR" }),
    );

    await expect(resetMysqlSlot(MYSQL_OPTS, ctx.deps)).rejects.toThrow(
      "Could not connect to MySQL at db:3306: Access denied for user 'root'",
    );
    expect(ctx.deps.connectMysql).toHaveBeenCalledTimes(1);
    expect(ctx.deps.sleep).not.toHaveBeenCalled();
  });

  it("generates a fresh password per call", async () => {
    ctx.deps.randomPassword.mockReturnValueOnce("first").mockReturnValueOnce("second");

    const a = await resetMysqlSlot(MYSQL_OPTS, ctx.deps);
    const b = await resetMysqlSlot(MYSQL_OPTS, ctx.deps);

    expect(ctx.deps.randomPassword).toHaveBeenCalledTimes(2);
    expect(a.password).toBe("first");
    expect(b.password).toBe("second");
  });

  it("grants data access on the baseline database when one is given", async () => {
    await resetMysqlSlot({ ...MYSQL_OPTS, baselineDatabase: "tester_base_app" }, ctx.deps);

    expect(ctx.mysql.query.mock.calls.at(-1)).toEqual([
      "GRANT SELECT, INSERT, UPDATE, DELETE ON `tester_base_app`.* TO 'tester_s3'@'%'",
    ]);
    expect(ctx.mysql.query).toHaveBeenCalledTimes(7);
  });

  it("grants nothing on a baseline database when none is given", async () => {
    await resetMysqlSlot(MYSQL_OPTS, ctx.deps);

    const sql = ctx.mysql.query.mock.calls.map(([statement]) => statement);
    expect(sql.some((statement) => statement.includes("tester_base_"))).toBe(false);
  });

  it("rejects an invalid baseline database name", async () => {
    await expect(
      resetMysqlSlot({ ...MYSQL_OPTS, baselineDatabase: "app`; DROP" }, ctx.deps),
    ).rejects.toThrow("Invalid baseline database: app`; DROP");
    expect(ctx.mysql.query).not.toHaveBeenCalled();
  });
});

describe("baselineDatabaseName / baselineUserName", () => {
  it("sanitises the repository name", () => {
    expect(baselineDatabaseName("My-Repo.x")).toBe("tester_base_my_repo_x");
  });

  it("truncates the database name to 64 characters", () => {
    expect(baselineDatabaseName("a".repeat(100))).toHaveLength(64);
  });

  it("truncates the user name to 32 characters", () => {
    const repo = "a-very-long-repository-name-indeed";
    expect(baselineUserName(repo)).toBe(baselineDatabaseName(repo).slice(0, 32));
    expect(baselineUserName(repo)).toHaveLength(32);
  });
});

describe("resetBaselineDatabase", () => {
  let ctx: ReturnType<typeof createDeps>;
  beforeEach(() => {
    ctx = createDeps();
  });

  it("recreates the baseline database and its user", async () => {
    const creds = await resetBaselineDatabase(
      { host: "db", port: 3306, rootPassword: "rootpw", repo: "App" },
      ctx.deps,
    );

    expect(ctx.deps.connectMysql).toHaveBeenCalledWith({
      host: "db",
      port: 3306,
      user: "root",
      password: "rootpw",
    });
    expect(ctx.mysql.query.mock.calls).toEqual([
      ["DROP DATABASE IF EXISTS `tester_base_app`"],
      ["CREATE DATABASE `tester_base_app`"],
      ["CREATE USER IF NOT EXISTS 'tester_base_app'@'%' IDENTIFIED BY ?", ["pw-1"]],
      ["ALTER USER 'tester_base_app'@'%' IDENTIFIED BY ?", ["pw-1"]],
      ["REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'tester_base_app'@'%'"],
      ["GRANT ALL PRIVILEGES ON `tester_base_app`.* TO 'tester_base_app'@'%'"],
    ]);
    expect(ctx.mysql.end).toHaveBeenCalledOnce();
    expect(creds).toEqual({
      database: "tester_base_app",
      user: "tester_base_app",
      password: "pw-1",
    });
  });
});

describe("recreateSlotDatabase", () => {
  let ctx: ReturnType<typeof createDeps>;
  beforeEach(() => {
    ctx = createDeps();
  });

  it("drops and creates the slot database only", async () => {
    await recreateSlotDatabase(
      { host: "db", port: 3306, rootPassword: "rootpw", slot: 2 },
      ctx.deps,
    );

    expect(ctx.mysql.query.mock.calls).toEqual([
      ["DROP DATABASE IF EXISTS `tester_s2`"],
      ["CREATE DATABASE `tester_s2`"],
    ]);
    expect(ctx.mysql.end).toHaveBeenCalledOnce();
  });
});

describe("cloneBaselineInto", () => {
  const CLONE_OPTS = { host: "db", port: 3306, rootPassword: "rootpw", repo: "app", slot: 2 };
  let ctx: ReturnType<typeof createDeps>;
  beforeEach(() => {
    ctx = createDeps();
    ctx.mysql.query.mockImplementation(async (sql, params) => {
      if (sql.startsWith("SELECT TABLE_NAME")) return [{ name: "orders" }, { name: "we`ird" }];
      if (sql.startsWith("SHOW CREATE TABLE")) {
        return [{ Table: "t", "Create Table": `CREATE TABLE for ${sql}` }];
      }
      if (sql.startsWith("SELECT COLUMN_NAME")) {
        return params?.[1] === "orders" ? [{ name: "id" }, { name: "total" }] : [{ name: "x" }];
      }
      return [];
    });
  });

  it("copies every baseline table into the slot database in order", async () => {
    const result = await cloneBaselineInto(CLONE_OPTS, ctx.deps);

    expect(result).toEqual({ tables: 2 });
    expect(ctx.mysql.query.mock.calls).toEqual([
      ["DROP DATABASE IF EXISTS `tester_s2`"],
      ["CREATE DATABASE `tester_s2`"],
      ["SET FOREIGN_KEY_CHECKS=0"],
      [
        "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
        ["tester_base_app"],
      ],
      ["USE `tester_s2`"],
      ["SHOW CREATE TABLE `tester_base_app`.`orders`"],
      ["CREATE TABLE for SHOW CREATE TABLE `tester_base_app`.`orders`"],
      [
        "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND EXTRA NOT LIKE '%GENERATED%' ORDER BY ORDINAL_POSITION",
        ["tester_base_app", "orders"],
      ],
      [
        "INSERT INTO `tester_s2`.`orders` (`id`, `total`) SELECT `id`, `total` FROM `tester_base_app`.`orders`",
      ],
      ["SHOW CREATE TABLE `tester_base_app`.`we``ird`"],
      ["CREATE TABLE for SHOW CREATE TABLE `tester_base_app`.`we``ird`"],
      [
        "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND EXTRA NOT LIKE '%GENERATED%' ORDER BY ORDINAL_POSITION",
        ["tester_base_app", "we`ird"],
      ],
      ["INSERT INTO `tester_s2`.`we``ird` (`x`) SELECT `x` FROM `tester_base_app`.`we``ird`"],
      ["SET FOREIGN_KEY_CHECKS=1"],
    ]);
    expect(ctx.mysql.end).toHaveBeenCalledOnce();
  });

  it("restores foreign-key checks and ends the connection when a query throws", async () => {
    ctx.mysql.query.mockImplementation(async (sql) => {
      if (sql.startsWith("SELECT TABLE_NAME")) throw new Error("boom");
      return [];
    });

    const error = await cloneBaselineInto(CLONE_OPTS, ctx.deps).catch((err: Error) => err);

    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain("boom");
    expect(String(error)).not.toContain("rootpw");
    expect(ctx.mysql.query.mock.calls.at(-1)).toEqual(["SET FOREIGN_KEY_CHECKS=1"]);
    expect(ctx.mysql.end).toHaveBeenCalledOnce();
  });
});

describe("typesenseApiKey", () => {
  it("reads TYPESENSE_API_KEY from the env", () => {
    expect(typesenseApiKey({ env: { TYPESENSE_API_KEY: "k1" }, args: ["--api-key=k2"] })).toBe(
      "k1",
    );
  });

  it("reads --api-key=<value>", () => {
    expect(typesenseApiKey({ args: ["--data-dir=/d", "--api-key=k2"] })).toBe("k2");
  });

  it("reads the arg following --api-key", () => {
    expect(typesenseApiKey({ args: ["--api-key", "k3"] })).toBe("k3");
  });

  it("returns undefined when no key is given", () => {
    expect(typesenseApiKey({ env: {}, args: ["--data-dir=/d"] })).toBeUndefined();
  });
});

describe("deleteTypesenseCollections / resetTypesenseSlot", () => {
  const TS_OPTS = { host: "search", port: 8108, apiKey: "secret-key" };
  let ctx: ReturnType<typeof createDeps>;
  beforeEach(() => {
    ctx = createDeps();
  });

  function programCollections(names: string[]) {
    ctx.deps.fetch.mockImplementation(async (_input, init) => {
      if (init?.method === "DELETE") return new Response("{}", { status: 200 });
      return new Response(JSON.stringify(names.map((name) => ({ name, num_documents: 1 }))), {
        status: 200,
      });
    });
  }

  it("deletes only the slot's collections", async () => {
    programCollections(["s1_products", "s10_x", "base_products"]);

    const deleted = await resetTypesenseSlot({ ...TS_OPTS, slot: 1 }, ctx.deps);

    expect(deleted).toEqual(["s1_products"]);
    expect(ctx.deps.fetch.mock.calls).toEqual([
      ["http://search:8108/collections", { headers: { "X-TYPESENSE-API-KEY": "secret-key" } }],
      [
        "http://search:8108/collections/s1_products",
        { method: "DELETE", headers: { "X-TYPESENSE-API-KEY": "secret-key" } },
      ],
    ]);
  });

  it("ignores a 404 on delete", async () => {
    ctx.deps.fetch
      .mockResolvedValueOnce(new Response(JSON.stringify([{ name: "p_a" }]), { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }));

    const deleted = await deleteTypesenseCollections({ ...TS_OPTS, prefix: "p_" }, ctx.deps);

    expect(deleted).toEqual(["p_a"]);
  });

  it("throws on a 500 without the API key in the message", async () => {
    ctx.deps.fetch.mockResolvedValue(new Response("oops", { status: 500 }));

    const error = await deleteTypesenseCollections({ ...TS_OPTS, prefix: "s1_" }, ctx.deps).catch(
      (err: Error) => err,
    );

    expect(String(error)).toContain("Typesense at search:8108 returned 500 for /collections");
    expect(String(error)).not.toContain("secret-key");
  });

  it("retries the first request while the container boots", async () => {
    ctx.deps.fetch
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(new Response("[]", { status: 200 }));

    await expect(resetTypesenseSlot({ ...TS_OPTS, slot: 1 }, ctx.deps)).resolves.toEqual([]);
    expect(ctx.deps.fetch).toHaveBeenCalledTimes(2);
    expect(ctx.deps.sleep).toHaveBeenCalledWith(1000);
  });

  it("rejects an invalid slot", async () => {
    await expect(resetTypesenseSlot({ ...TS_OPTS, slot: 0 }, ctx.deps)).rejects.toThrow(
      "Invalid tester slot",
    );
    expect(ctx.deps.fetch).not.toHaveBeenCalled();
  });
});

describe("resetRedisSlot", () => {
  let ctx: ReturnType<typeof createDeps>;
  beforeEach(() => {
    ctx = createDeps();
  });

  it("flushes then closes", async () => {
    await resetRedisSlot(REDIS_OPTS, ctx.deps);

    expect(ctx.deps.connectRedis).toHaveBeenCalledWith({ host: "cache", port: 6379 });
    expect(ctx.redis.flushAll).toHaveBeenCalledOnce();
    expect(ctx.redis.close).toHaveBeenCalledOnce();
    expect(ctx.redis.flushAll.mock.invocationCallOrder[0]).toBeLessThan(
      ctx.redis.close.mock.invocationCallOrder[0],
    );
  });

  it("closes when flushAll rejects", async () => {
    ctx.redis.flushAll.mockRejectedValueOnce(new Error("boom"));

    await expect(resetRedisSlot(REDIS_OPTS, ctx.deps)).rejects.toThrow("boom");
    expect(ctx.redis.close).toHaveBeenCalledOnce();
  });

  it("retries a rejected connect", async () => {
    ctx.deps.connectRedis
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(ctx.redis);

    await resetRedisSlot(REDIS_OPTS, ctx.deps);

    expect(ctx.deps.connectRedis).toHaveBeenCalledTimes(2);
    expect(ctx.deps.sleep).toHaveBeenCalledWith(1000);
    expect(ctx.redis.flushAll).toHaveBeenCalledOnce();
  });
});
