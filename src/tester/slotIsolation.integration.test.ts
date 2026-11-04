import { describe, it, expect, afterEach } from "vitest";
import { createConnection, type Connection } from "mysql2/promise";
import { createClient } from "redis";
import { z } from "zod";
import {
  baselineDatabaseName,
  cloneBaselineInto,
  resetBaselineDatabase,
  resetMysqlSlot,
  resetRedisSlot,
  resetTypesenseSlot,
} from "./slotIsolation.js";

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

  const REPO = "slot-isolation-it";
  const BASE = baselineDatabaseName(REPO);

  it("lets a slot user write baseline data but not change its schema", async () => {
    await resetBaselineDatabase({ ...target(), repo: REPO });
    const root = await connectAs("root", target().rootPassword);
    await root.query(`CREATE TABLE \`${BASE}\`.\`items\` (\`id\` INT PRIMARY KEY)`);

    const slot = await resetMysqlSlot({ ...target(), slot: 1, baselineDatabase: BASE });
    const conn = await connectAs(slot.user, slot.password);

    await conn.query(`INSERT INTO \`${BASE}\`.\`items\` (\`id\`) VALUES (1)`);
    await expect(
      conn.query(`ALTER TABLE \`${BASE}\`.\`items\` ADD COLUMN \`extra\` INT`),
    ).rejects.toThrow(/denied/i);
  });

  it("clones baseline tables with foreign keys, rows and auto-increment", async () => {
    await resetBaselineDatabase({ ...target(), repo: REPO });
    const root = await connectAs("root", target().rootPassword);
    await root.query(
      `CREATE TABLE \`${BASE}\`.\`parent\` (\`id\` INT AUTO_INCREMENT PRIMARY KEY, \`label\` VARCHAR(20))`,
    );
    await root.query(
      `CREATE TABLE \`${BASE}\`.\`child\` (\`id\` INT AUTO_INCREMENT PRIMARY KEY, \`parent_id\` INT NOT NULL, CONSTRAINT \`child_parent_fk\` FOREIGN KEY (\`parent_id\`) REFERENCES \`parent\` (\`id\`))`,
    );
    await root.query(`INSERT INTO \`${BASE}\`.\`parent\` (\`label\`) VALUES ('a'), ('b'), ('c')`);
    await root.query(`INSERT INTO \`${BASE}\`.\`child\` (\`parent_id\`) VALUES (1), (3)`);

    const result = await cloneBaselineInto({ ...target(), repo: REPO, slot: 1 });
    expect(result).toEqual({ tables: 2 });

    const [constraints] = await root.query(
      "SELECT CONSTRAINT_NAME AS name, TABLE_NAME AS tableName, REFERENCED_TABLE_NAME AS referenced FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?",
      ["tester_s1"],
    );
    expect(
      z
        .array(z.object({ name: z.string(), tableName: z.string(), referenced: z.string() }))
        .parse(constraints),
    ).toEqual([{ name: "child_parent_fk", tableName: "child", referenced: "parent" }]);

    const [childRows] = await root.query(
      "SELECT `parent_id` AS parentId FROM `tester_s1`.`child` ORDER BY `id`",
    );
    expect(z.array(z.object({ parentId: z.number() })).parse(childRows)).toEqual([
      { parentId: 1 },
      { parentId: 3 },
    ]);

    const [inserted] = await root.query("INSERT INTO `tester_s1`.`parent` (`label`) VALUES ('d')");
    expect(z.object({ insertId: z.number() }).parse(inserted).insertId).toBe(4);
  });
});

const typesenseUrl = process.env.CLACK_IT_TYPESENSE_URL;

describe.skipIf(!typesenseUrl)("resetTypesenseSlot against a real Typesense", () => {
  it("deletes only the slot's collections", async () => {
    const url = new URL(typesenseUrl ?? "");
    const target = { ...hostPort(url, 8108), apiKey: decodeURIComponent(url.password) };
    const base = `http://${target.host}:${target.port}`;
    const headers = { "X-TYPESENSE-API-KEY": target.apiKey, "Content-Type": "application/json" };
    for (const name of ["s1_products", "base_products"]) {
      await fetch(`${base}/collections/${name}`, { method: "DELETE", headers });
      const created = await fetch(`${base}/collections`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name, fields: [{ name: "title", type: "string" }] }),
      });
      expect(created.ok).toBe(true);
    }

    expect(await resetTypesenseSlot({ ...target, slot: 1 })).toEqual(["s1_products"]);

    const listed = await fetch(`${base}/collections`, { headers });
    const names = z
      .array(z.object({ name: z.string() }))
      .parse(await listed.json())
      .map((c) => c.name);
    expect(names).toContain("base_products");
    expect(names).not.toContain("s1_products");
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
