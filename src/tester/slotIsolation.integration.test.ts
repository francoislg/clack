import { describe, it, expect, afterEach } from "vitest";
import { createConnection, type Connection } from "mysql2/promise";
import { createClient } from "redis";
import { resetMysqlSlot, resetRedisSlot } from "./slotIsolation.js";

const mysqlUrl = process.env.CLACK_IT_MYSQL_URL;
const redisUrl = process.env.CLACK_IT_REDIS_URL;

function hostPort(url: URL, defaultPort: number): { host: string; port: number } {
  return { host: url.hostname, port: url.port ? Number(url.port) : defaultPort };
}

describe.skipIf(!mysqlUrl)("resetMysqlSlot against a real MySQL", () => {
  const opened: Connection[] = [];

  afterEach(async () => {
    for (const conn of opened.splice(0)) {
      await conn.end().catch(() => undefined);
    }
  });

  function target() {
    const url = new URL(mysqlUrl ?? "");
    return { ...hostPort(url, 3306), rootPassword: decodeURIComponent(url.password) };
  }

  async function connectAs(user: string, password: string, database?: string) {
    const conn = await createConnection({
      ...hostPort(new URL(mysqlUrl ?? ""), 3306),
      user,
      password,
      database,
    });
    opened.push(conn);
    return conn;
  }

  it("keeps slot users out of each other's databases", async () => {
    await resetMysqlSlot({ ...target(), slot: 1 });
    const slot2 = await resetMysqlSlot({ ...target(), slot: 2 });

    const conn = await connectAs(slot2.user, slot2.password);
    await expect(conn.query("SELECT * FROM `tester_s1`.`missing`")).rejects.toThrow(/denied/i);
    await expect(conn.query("DROP DATABASE `tester_s1`")).rejects.toThrow(/denied/i);
  });

  it("drops slot data on reset", async () => {
    const slot1 = await resetMysqlSlot({ ...target(), slot: 1 });
    const conn = await connectAs(slot1.user, slot1.password, slot1.database);
    await conn.query("CREATE TABLE `kept` (`id` INT)");

    await resetMysqlSlot({ ...target(), slot: 1 });

    const root = await connectAs("root", target().rootPassword);
    const [rows] = await root.query(
      "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
      ["tester_s1"],
    );
    expect(rows).toEqual([]);
  });

  it("invalidates the previous password on reset", async () => {
    const before = await resetMysqlSlot({ ...target(), slot: 1 });
    await resetMysqlSlot({ ...target(), slot: 1 });

    await expect(connectAs(before.user, before.password)).rejects.toThrow(/Access denied/i);
  });
});

describe.skipIf(!redisUrl)("resetRedisSlot against a real Redis", () => {
  it("flushes existing keys", async () => {
    const target = hostPort(new URL(redisUrl ?? ""), 6379);
    const client = createClient({ socket: { ...target, reconnectStrategy: false } });
    await client.connect();
    try {
      await client.set("slot-isolation-it", "1");

      await resetRedisSlot(target);

      expect(await client.get("slot-isolation-it")).toBeNull();
    } finally {
      await client.close();
    }
  });
});
