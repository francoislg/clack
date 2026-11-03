import { z } from "zod";

export const OAUTH_ERROR_CODES = [
  "invalid_request",
  "unauthorized_client",
  "access_denied",
  "unsupported_response_type",
  "invalid_scope",
  "server_error",
  "temporarily_unavailable",
] as const;

export type OAuthErrorCode = (typeof OAUTH_ERROR_CODES)[number];

export const codeZod = z.string().regex(/^[A-Za-z0-9._~/+=-]{1,2048}$/);
export const stateZod = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const errorZod = z.enum(OAUTH_ERROR_CODES);
export const hashZod = z.string().regex(/^[0-9a-f]{64}$/);

export const statesBodyZod = z.strictObject({ hash: hashZod });
export const claimBodyZod = z.strictObject({ hashes: z.array(hashZod).min(1).max(50) });

export type ParsedCallback =
  | { kind: "code"; state: string; code: string }
  | { kind: "error"; state: string; error: OAuthErrorCode }
  | { kind: "invalid" };

/** Reads only `code`, `state` and `error`; a present `error` wins over `code`. */
export function parseCallback(query: URLSearchParams): ParsedCallback {
  const state = stateZod.safeParse(query.get("state"));
  if (!state.success) return { kind: "invalid" };
  const rawError = query.get("error");
  if (rawError !== null) {
    const error = errorZod.safeParse(rawError);
    return error.success
      ? { kind: "error", state: state.data, error: error.data }
      : { kind: "invalid" };
  }
  const code = codeZod.safeParse(query.get("code"));
  if (!code.success) return { kind: "invalid" };
  return { kind: "code", state: state.data, code: code.data };
}
