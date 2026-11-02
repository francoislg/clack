import { timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function hostWithoutPort(host: string): string {
  const lower = host.toLowerCase();
  const colon = lower.lastIndexOf(":");
  return colon === -1 ? lower : lower.slice(0, colon);
}

/** True when the request names the sidecar's secret alias, carries the token, or is loopback (when allowed). */
export function hasAccess(
  input: { host: string | undefined; tokenHeader: string | undefined },
  opts: { name: string; token: string; allowLoopback: boolean },
): boolean {
  const host = input.host === undefined ? undefined : hostWithoutPort(input.host);
  if (host !== undefined && safeEqual(host, `sc-${opts.name}-${opts.token}`)) return true;
  if (input.tokenHeader !== undefined && safeEqual(input.tokenHeader, opts.token)) return true;
  return opts.allowLoopback && (host === "127.0.0.1" || host === "localhost");
}
