/**
 * In-memory registry of secret values and the scrubber that removes them
 * from text. The registry is process-local: it is never persisted or logged,
 * and it only grows.
 */

const MIN_SECRET_LENGTH = 8;
const REDACTED = "[redacted]";
const PEM_BLOCK = /-----BEGIN [^-\n]+-----\r?\n([\s\S]*?)\r?\n?-----END [^-\n]+-----/g;
const NEEDS_JSON_ESCAPE = /[\n"\\]/;

const registry = new Set<string>();
let sortedCache: string[] | null = null;

function addValue(value: string): void {
  if (value.length < MIN_SECRET_LENGTH || registry.has(value)) return;
  registry.add(value);
  sortedCache = null;
}

export function registerSecret(value: string): void {
  if (value.length < MIN_SECRET_LENGTH) return;
  addValue(value);
  if (NEEDS_JSON_ESCAPE.test(value)) {
    addValue(JSON.stringify(value).slice(1, -1));
  }
}

function registerPemBodies(content: string): void {
  for (const match of content.matchAll(PEM_BLOCK)) {
    const lines = (match[1] ?? "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) continue;
    registerSecret(lines.join(""));
    registerSecret(lines.join("\n"));
  }
}

function readPrivateKeyField(content: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const privateKey: unknown = Reflect.get(parsed, "private_key");
  return typeof privateKey === "string" ? privateKey : null;
}

export function registerPemOrJsonFile(content: string): void {
  registerSecret(content);
  // A one-value file (the secrets key) usually ends in a newline its uses don't carry.
  if (content.trim() !== content) registerSecret(content.trim());
  registerPemBodies(content);
  const privateKey = readPrivateKeyField(content);
  if (privateKey !== null) {
    registerSecret(privateKey);
    registerPemBodies(privateKey);
  }
}

function sortedSecrets(): string[] {
  sortedCache ??= [...registry].sort((a, b) => b.length - a.length);
  return sortedCache;
}

export function scrub(text: string): string {
  if (registry.size === 0) return text;
  let result = text;
  for (const secret of sortedSecrets()) {
    if (result.includes(secret)) result = result.split(secret).join(REDACTED);
  }
  return result;
}

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Replaces `container[key]` with its scrubbed deep copy. */
function scrubSlot(container: object, key: PropertyKey): void {
  const entry: unknown = Reflect.get(container, key);
  if (typeof entry === "string") {
    Reflect.set(container, key, scrub(entry));
    return;
  }
  if (Array.isArray(entry)) {
    const copy = [...entry];
    Reflect.set(container, key, copy);
    for (let i = 0; i < copy.length; i++) scrubSlot(copy, i);
    return;
  }
  if (entry !== null && typeof entry === "object" && isPlainObject(entry)) {
    const copy = Object.assign(Object.create(Object.getPrototypeOf(entry)), entry);
    Reflect.set(container, key, copy);
    for (const childKey of Object.keys(copy)) scrubSlot(copy, childKey);
  }
}

export function scrubDeep<T>(value: T): T {
  const box = { value };
  scrubSlot(box, "value");
  return box.value;
}
