import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  resetMysqlSlot,
  resetRedisSlot,
  slotIdentifier,
  type MysqlConnection,
  type RedisConnection,
  type SlotIsolationDeps,
} from "./slotIsolation.js";

function createDeps() {
  const mysql = {
    query: vi.fn<MysqlConnection["query"]>().mockResolvedValue(undefined),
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
    ctx.mysql.query.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("boom"));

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
