/**
 * Hosts a question's external images on Slack before it posts. Each top-level `image` block's
 * `image_url` is downloaded, uploaded unshared to Slack, and the block is rewritten to reference
 * the uploaded file through `slack_file`. Any image that can't be hosted keeps its original URL.
 */
import { isIP } from "node:net";
import type { z } from "zod";
import type { BlockSchema, PluginLogger } from "../../../../plugins-sdk/sdk.js";
import type { PostQuestionsSlackDeps } from "./postQuestions.js";

/** How long one image download may take before it is abandoned. */
export const IMAGE_FETCH_TIMEOUT_MS = 10_000;

/** Largest image (in bytes) that is downloaded and re-uploaded to Slack. */
export const MAX_HOSTED_IMAGE_BYTES = 5 * 1024 * 1024;

/** Content types that are hosted on Slack, mapped to the file extension used for the upload. */
export const HOSTABLE_IMAGE_TYPES: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
};

/** A block as `post_questions` receives it: the parsed output of the SDK's `BlockSchema`. */
export type AuthoredBlock = z.infer<typeof BlockSchema>;

const BLOCKED_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8
  [0x0a000000, 8], // 10.0.0.0/8
  [0x7f000000, 8], // 127.0.0.0/8
  [0xa9fe0000, 16], // 169.254.0.0/16
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0a80000, 16], // 192.168.0.0/16
  [0x64400000, 10], // 100.64.0.0/10
];

function ipv4ToInt(address: string): number {
  return address.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);
}

function isBlockedIpv4(address: string): boolean {
  const value = ipv4ToInt(address);
  return BLOCKED_IPV4_RANGES.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    return Math.floor(value / size) === Math.floor(base / size);
  });
}

/** The eight 16-bit groups of an IPv6 address (an embedded dotted IPv4 tail becomes two groups). */
function ipv6Groups(address: string): number[] {
  let text = address.toLowerCase();
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail !== null) {
    const v4 = ipv4ToInt(tail[1]);
    text = `${text.slice(0, tail.index)}${Math.floor(v4 / 65536).toString(16)}:${(v4 % 65536).toString(16)}`;
  }
  const [head, rest] = text.split("::");
  const parse = (part: string | undefined): number[] =>
    part === undefined || part === "" ? [] : part.split(":").map((g) => Number.parseInt(g, 16));
  const left = parse(head);
  if (rest === undefined) return left;
  const right = parse(rest);
  return [...left, ...Array.from({ length: 8 - left.length - right.length }, () => 0), ...right];
}

function isBlockedIpv6(address: string): boolean {
  const g = ipv6Groups(address);
  if (g.slice(0, 7).every((x) => x === 0) && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return isBlockedIpv4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
  }
  return false;
}

/**
 * Throw unless `url` may be downloaded: https only, and never a local name (`localhost`,
 * `*.localhost`, `*.internal`) or an IP literal in a private, loopback, link-local,
 * unique-local or unspecified range. Pure.
 */
export function assertFetchableImageUrl(url: URL): void {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const blocked =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    (isIP(host) === 4 && isBlockedIpv4(host)) ||
    (isIP(host) === 6 && isBlockedIpv6(host));
  if (blocked) throw new Error(`blocked host ${url.hostname}`);
  if (url.protocol !== "https:") throw new Error(`unsupported scheme ${url.protocol}`);
}

/** The `image_url` of every top-level image block that references an external URL. */
export function collectImageUrls(blocks: readonly AuthoredBlock[]): string[] {
  const urls: string[] = [];
  for (const block of blocks) {
    if (block.type === "image" && typeof block.image_url === "string") {
      urls.push(block.image_url);
    }
  }
  return urls;
}

/**
 * Download and upload every distinct URL in parallel. Returns url → Slack file id for the images
 * that were hosted; a failed download or upload is logged and left out. Never throws.
 */
export async function hostImages(
  requests: ReadonlyArray<{ url: string; questionId: string }>,
  deps: Pick<PostQuestionsSlackDeps, "fetchImage" | "uploadImage">,
  logger: Pick<PluginLogger, "warn">,
): Promise<Map<string, string>> {
  const byUrl = new Map<string, string>();
  for (const { url, questionId } of requests) {
    if (!byUrl.has(url)) byUrl.set(url, questionId);
  }

  const hosted = new Map<string, string>();
  await Promise.all(
    [...byUrl].map(async ([url, questionId]) => {
      let reason: string;
      try {
        const { data, mimeType } = await deps.fetchImage(url);
        const ext = HOSTABLE_IMAGE_TYPES[mimeType] ?? "png";
        const id = await deps.uploadImage({
          filename: `trivia-${questionId}.${ext}`,
          data,
        });
        if (id !== null) {
          hosted.set(url, id);
          return;
        }
        reason = "upload returned no file id";
      } catch (err) {
        reason = err instanceof Error ? err.message : String(err);
      }
      logger.warn(
        `[post_questions] image for question ${questionId} not hosted, keeping its URL: ${reason}`,
      );
    }),
  );
  return hosted;
}

/** Point every top-level image block whose URL was hosted at its Slack file instead. Pure. */
export function rewriteImageBlocks(
  blocks: readonly AuthoredBlock[],
  hosted: ReadonlyMap<string, string>,
): AuthoredBlock[] {
  return blocks.map((block) => {
    if (block.type !== "image" || typeof block.image_url !== "string") return block;
    const id = hosted.get(block.image_url);
    if (id === undefined) return block;
    const rewritten: AuthoredBlock = {
      type: "image",
      slack_file: { id },
      alt_text: block.alt_text,
      ...(block.title !== undefined ? { title: block.title } : {}),
      ...(typeof block.block_id === "string" ? { block_id: block.block_id } : {}),
    };
    return rewritten;
  });
}
