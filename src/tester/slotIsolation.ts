/**
 * Per-slot isolation for shared tester services (MySQL, Redis). Each tester
 * slot gets its own MySQL database and user, reset before a run, and Redis is
 * flushed. SQL identifiers come only from the integer slot; passwords are
 * bound parameters. Connecting retries transient errors (the container accepts
 * TCP before MySQL/Redis finish initializing) and fails fast on access denied.
 */
import { randomBytes } from "node:crypto";
import { createConnection } from "mysql2/promise";
import { createClient } from "redis";

export interface MysqlSlotCredentials {
  database: string;
  user: string;
  password: string;
}

export interface MysqlConnection {
  query(sql: string, params?: unknown[]): Promise<void>;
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
}

export const defaultSlotIsolationDeps: SlotIsolationDeps = {
  async connectMysql({ host, port, user, password }) {
    const conn = await createConnection({ host, port, user, password });
    return {
      query: async (sql, params) => {
        await conn.query(sql, params);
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

export async function resetMysqlSlot(
  opts: { host: string; port: number; rootPassword: string; slot: number },
  deps: SlotIsolationDeps = defaultSlotIsolationDeps,
): Promise<MysqlSlotCredentials> {
  const id = slotIdentifier(opts.slot);
  const conn = await connectWithRetry(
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
  try {
    const pw = deps.randomPassword();
    await conn.query(`DROP DATABASE IF EXISTS \`${id}\``);
    await conn.query(`CREATE DATABASE \`${id}\``);
    await conn.query(`CREATE USER IF NOT EXISTS '${id}'@'%' IDENTIFIED BY ?`, [pw]);
    await conn.query(`ALTER USER '${id}'@'%' IDENTIFIED BY ?`, [pw]);
    await conn.query(`REVOKE ALL PRIVILEGES, GRANT OPTION FROM '${id}'@'%'`);
    await conn.query(`GRANT ALL PRIVILEGES ON \`${id}\`.* TO '${id}'@'%'`);
    return { database: id, user: id, password: pw };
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
