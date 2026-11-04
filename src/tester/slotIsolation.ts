/**
 * Per-slot isolation for shared tester services (MySQL, Redis, Typesense).
 * Each tester slot gets its own MySQL database and user, reset before a run,
 * and Redis is flushed. A repository can keep a baseline database
 * (`tester_base_<repo>`) with its own user; a slot user can be granted data
 * access (no DDL) to it, and `cloneBaselineInto` recreates a slot database as
 * a copy of the baseline: every base table's `SHOW CREATE TABLE` (foreign keys
 * and AUTO_INCREMENT included) followed by an `INSERT … SELECT` of its
 * non-generated columns, with foreign-key checks off during the copy.
 * Typesense is reset by deleting the collections named with the slot's `s<N>_`
 * prefix. Slot SQL identifiers come only from the integer slot, baseline names
 * are sanitised to `[a-z0-9_]`, table names read from the database are
 * backtick-quoted, and passwords are bound parameters. Connecting retries
 * transient errors (the container accepts TCP before the service finishes
 * initializing) and fails fast on access denied. Errors never carry the root
 * password or the Typesense API key.
 */
import { randomBytes } from "node:crypto";
import { createConnection } from "mysql2/promise";
import { createClient } from "redis";
import { z } from "zod";

export interface MysqlSlotCredentials {
  database: string;
  user: string;
  password: string;
}

/** Rows a query returns, unparsed: callers read them through a zod schema. */
export type MysqlRows = unknown[];

export interface MysqlConnection {
  query(sql: string, params?: unknown[]): Promise<MysqlRows>;
  end(): Promise<void>;
}

export interface RedisConnection {
  flushAll(): Promise<void>;
  close(): Promise<void>;
}

export interface SlotIsolationDeps {
  connectMysql(opts: {
    host: string;
    port: number;
    user: string;
    password: string;
  }): Promise<MysqlConnection>;
  connectRedis(opts: { host: string; port: number }): Promise<RedisConnection>;
  sleep(ms: number): Promise<void>;
  randomPassword(): string;
  fetch: typeof fetch;
}

const HTTP_REQUEST_TIMEOUT_MS = 10_000;

export const defaultSlotIsolationDeps: SlotIsolationDeps = {
  async connectMysql({ host, port, user, password }) {
    const conn = await createConnection({ host, port, user, password });
    return {
      query: async (sql, params) => {
        const [rows] = await conn.query(sql, params);
        return Array.isArray(rows) ? rows : [];
      },
      end: async () => {
        await conn.end();
      },
    };
  },
  async connectRedis({ host, port }) {
    const client = createClient({ socket: { host, port, reconnectStrategy: false } });
    await client.connect();
    return {
      flushAll: async () => {
        await client.flushAll();
      },
      close: async () => {
        await client.close();
      },
    };
  },
  sleep: async (ms) => {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
  },
  randomPassword: () => randomBytes(24).toString("base64url"),
  fetch: (input, init) =>
    globalThis.fetch(input, { ...init, signal: AbortSignal.timeout(HTTP_REQUEST_TIMEOUT_MS) }),
};

const CONNECT_ATTEMPTS = 60;
const CONNECT_RETRY_MS = 1000;

export function slotIdentifier(slot: number): string {
  if (!Number.isSafeInteger(slot) || slot < 1) {
    throw new Error(`Invalid tester slot: ${slot}`);
  }
  return `tester_s${slot}`;
}

function isFatalConnectError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "ER_ACCESS_DENIED_ERROR"
  );
}

async function connectWithRetry<T>(
  label: string,
  connect: () => Promise<T>,
  deps: SlotIsolationDeps,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt++) {
    try {
      return await connect();
    } catch (err) {
      lastError = err;
      if (isFatalConnectError(err)) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(`Could not connect to ${label}: ${reason}`);
      }
      if (attempt < CONNECT_ATTEMPTS) await deps.sleep(CONNECT_RETRY_MS);
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Could not connect to ${label} after ${CONNECT_ATTEMPTS} attempts: ${reason}`);
}

const BASELINE_DATABASE_PREFIX = "tester_base_";
const BASELINE_DATABASE_PATTERN = new RegExp(`^${BASELINE_DATABASE_PREFIX}[a-z0-9_]+$`);
// MySQL caps database names at 64 characters and user names at 32.
const MYSQL_DATABASE_NAME_MAX = 64;
const MYSQL_USER_NAME_MAX = 32;

export function baselineDatabaseName(repo: string): string {
  const sanitized = repo.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  return (BASELINE_DATABASE_PREFIX + sanitized).slice(0, MYSQL_DATABASE_NAME_MAX);
}

export function baselineUserName(repo: string): string {
  return baselineDatabaseName(repo).slice(0, MYSQL_USER_NAME_MAX);
}

function quoteIdent(name: string): string {
  return "`" + name.replace(/`/g, "``") + "`";
}

interface RootTarget {
  host: string;
  port: number;
  rootPassword: string;
}

async function connectRoot(opts: RootTarget, deps: SlotIsolationDeps): Promise<MysqlConnection> {
  return connectWithRetry(
    `MySQL at ${opts.host}:${opts.port}`,
    () =>
      deps.connectMysql({
        host: opts.host,
        port: opts.port,
        user: "root",
        password: opts.rootPassword,
      }),
    deps,
  );
}

async function recreateDatabase(conn: MysqlConnection, database: string): Promise<void> {
  await conn.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await conn.query(`CREATE DATABASE \`${database}\``);
}

async function resetUser(
  conn: MysqlConnection,
  user: string,
  database: string,
  deps: SlotIsolationDeps,
): Promise<string> {
  const pw = deps.randomPassword();
  await conn.query(`CREATE USER IF NOT EXISTS '${user}'@'%' IDENTIFIED BY ?`, [pw]);
  await conn.query(`ALTER USER '${user}'@'%' IDENTIFIED BY ?`, [pw]);
  await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM '${user}'@'%'`);
  await conn.query(`GRANT ALL PRIVILEGES ON \`${database}\`.* TO '${user}'@'%'`);
  return pw;
}

export async function resetMysqlSlot(
  opts: RootTarget & { slot: number; baselineDatabase?: string },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<MysqlSlotCredentials> {
  const id = slotIdentifier(opts.slot);
  const { baselineDatabase } = opts;
  if (baselineDatabase !== undefined && !BASELINE_DATABASE_PATTERN.test(baselineDatabase)) {
    throw new Error(`Invalid baseline database: ${baselineDatabase}`);
  }
  const conn = await connectRoot(opts, deps);
  try {
    await recreateDatabase(conn, id);
    const pw = await resetUser(conn, id, id, deps);
    if (baselineDatabase !== undefined) {
      await conn.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON \`${baselineDatabase}\`.* TO '${id}'@'%'`,
      );
    }
    return { database: id, user: id, password: pw };
  } finally {
    await conn.end();
  }
}

export async function resetBaselineDatabase(
  opts: RootTarget & { repo: string },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<MysqlSlotCredentials> {
  const database = baselineDatabaseName(opts.repo);
  const user = baselineUserName(opts.repo);
  const conn = await connectRoot(opts, deps);
  try {
    await recreateDatabase(conn, database);
    const password = await resetUser(conn, user, database, deps);
    return { database, user, password };
  } finally {
    await conn.end();
  }
}

export async function recreateSlotDatabase(
  opts: RootTarget & { slot: number },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<void> {
  const id = slotIdentifier(opts.slot);
  const conn = await connectRoot(opts, deps);
  try {
    await recreateDatabase(conn, id);
  } finally {
    await conn.end();
  }
}

const NameRowsSchema = z.array(z.object({ name: z.string() }));
const CreateTableRowsSchema = z.array(z.object({ "Create Table": z.string() })).min(1);

export async function cloneBaselineInto(
  opts: RootTarget & { repo: string; slot: number },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<{ tables: number }> {
  const slotDb = slotIdentifier(opts.slot);
  const baseDb = baselineDatabaseName(opts.repo);
  const conn = await connectRoot(opts, deps);
  try {
    await recreateDatabase(conn, slotDb);
    await conn.query("SET FOREIGN_KEY_CHECKS=0");
    try {
      const tables = NameRowsSchema.parse(
        await conn.query(
          "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
          [baseDb],
        ),
      ).map((row) => row.name);
      await conn.query(`USE ${quoteIdent(slotDb)}`);
      for (const table of tables) {
        const source = `${quoteIdent(baseDb)}.${quoteIdent(table)}`;
        const [created] = CreateTableRowsSchema.parse(
          await conn.query(`SHOW CREATE TABLE ${source}`),
        );
        await conn.query(created["Create Table"]);
        const columns = NameRowsSchema.parse(
          await conn.query(
            "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND EXTRA NOT LIKE '%GENERATED%' ORDER BY ORDINAL_POSITION",
            [baseDb, table],
          ),
        )
          .map((row) => quoteIdent(row.name))
          .join(", ");
        await conn.query(
          `INSERT INTO ${quoteIdent(slotDb)}.${quoteIdent(table)} (${columns}) SELECT ${columns} FROM ${source}`,
        );
      }
      return { tables: tables.length };
    } finally {
      await conn.query("SET FOREIGN_KEY_CHECKS=1");
    }
  } finally {
    await conn.end();
  }
}

export async function resetRedisSlot(
  opts: { host: string; port: number },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<void> {
  const client = await connectWithRetry(
    `Redis at ${opts.host}:${opts.port}`,
    () => deps.connectRedis({ host: opts.host, port: opts.port }),
    deps,
  );
  try {
    await client.flushAll();
  } finally {
    await client.close();
  }
}

export function typesenseApiKey(spec: {
  env?: Record<string, string>;
  args?: string[];
}): string | undefined {
  const fromEnv = spec.env?.TYPESENSE_API_KEY;
  if (fromEnv) return fromEnv;
  const args = spec.args ?? [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--api-key=")) return arg.slice("--api-key=".length);
    if (arg === "--api-key" && i + 1 < args.length) return args[i + 1];
  }
  return undefined;
}

const TypesenseCollectionsSchema = z.array(z.object({ name: z.string() }).passthrough());

export async function deleteTypesenseCollections(
  opts: { host: string; port: number; apiKey: string; prefix: string },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<string[]> {
  const label = `Typesense at ${opts.host}:${opts.port}`;
  const base = `http://${opts.host}:${opts.port}`;
  const headers = { "X-TYPESENSE-API-KEY": opts.apiKey };
  const listPath = "/collections";
  const listResponse = await connectWithRetry(
    label,
    () => deps.fetch(`${base}${listPath}`, { headers }),
    deps,
  );
  if (!listResponse.ok) {
    throw new Error(`${label} returned ${listResponse.status} for ${listPath}`);
  }
  const collections = TypesenseCollectionsSchema.parse(await listResponse.json());
  const deleted: string[] = [];
  for (const { name } of collections) {
    if (!name.startsWith(opts.prefix)) continue;
    const path = `/collections/${encodeURIComponent(name)}`;
    const response = await deps.fetch(`${base}${path}`, { method: "DELETE", headers });
    if (!response.ok && response.status !== 404) {
      throw new Error(`${label} returned ${response.status} for ${path}`);
    }
    deleted.push(name);
  }
  return deleted;
}

export async function resetTypesenseSlot(
  opts: { host: string; port: number; apiKey: string; slot: number },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<string[]> {
  slotIdentifier(opts.slot);
  return deleteTypesenseCollections(
    { host: opts.host, port: opts.port, apiKey: opts.apiKey, prefix: `s${opts.slot}_` },
    deps,
  );
}
