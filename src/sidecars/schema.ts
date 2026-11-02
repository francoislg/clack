import { z } from "zod";

export const SIDECAR_NAME_PATTERN = /^[a-z][a-z0-9-]{0,23}$/;

const ALLOW_RULE_PATTERN = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|\*) (\*|\/\S*)$/;
const HEADER_NAME_PATTERN = /^[A-Za-z0-9-]+$/;
const DIGEST_PATTERN = /@sha256:[0-9a-f]{64}$/;

const port = z.number().int().min(1).max(65535);

export const allowRuleZod = z
  .string()
  .regex(
    ALLOW_RULE_PATTERN,
    'allow rule must be "<METHOD> <path glob>", e.g. "GET *" or "POST /api/dataset*"',
  );

export const credentialFileZod = z
  .string()
  .regex(/^[A-Za-z0-9._-]+$/, "credential must be a plain file name")
  .refine((s) => s !== "." && s !== "..", "credential must be a plain file name");

function isOriginUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === "" &&
    url.username === "" &&
    url.password === "" &&
    !value.includes("?") &&
    !value.includes("#")
  );
}

export const upstreamZod = z
  .url()
  .refine(isOriginUrl, "upstream must be an origin like https://host[:port], with no path");

export const googleIapEntryZod = z.strictObject({
  kind: z.literal("googleIap"),
  port,
  upstream: upstreamZod,
  allow: z.array(allowRuleZod).min(1),
  credential: credentialFileZod,
  audience: z.string().min(1).optional(),
  authHeader: z.string().regex(HEADER_NAME_PATTERN).default("authorization"),
});

export const headerEntryZod = z.strictObject({
  kind: z.literal("header"),
  port,
  upstream: upstreamZod,
  allow: z.array(allowRuleZod).min(1),
  credential: credentialFileZod,
  header: z.string().regex(HEADER_NAME_PATTERN),
  format: z.string().refine((s) => s.includes("{secret}"), "format must contain {secret}"),
});

function isBuildFolder(build: string): boolean {
  if (build === "" || build.startsWith("/") || build.includes("\\")) return false;
  return !build.split("/").includes("..");
}

function isPinnedImage(image: string): boolean {
  if (DIGEST_PATTERN.test(image)) return true;
  const lastSlash = image.lastIndexOf("/");
  const lastColon = image.lastIndexOf(":");
  if (lastColon <= lastSlash) return false;
  const tag = image.slice(lastColon + 1);
  return tag !== "" && tag !== "latest";
}

export const customEntryZod = z
  .strictObject({
    kind: z.literal("custom"),
    port,
    credential: credentialFileZod.optional(),
    build: z.string().optional(),
    image: z.string().optional(),
  })
  .superRefine((entry, ctx) => {
    if ((entry.build === undefined) === (entry.image === undefined)) {
      ctx.addIssue({ code: "custom", message: "custom entry needs exactly one of build or image" });
      return;
    }
    if (entry.build !== undefined && !isBuildFolder(entry.build)) {
      ctx.addIssue({
        code: "custom",
        path: ["build"],
        message: "build must be a folder under data/sidecars/",
      });
    }
    if (entry.image !== undefined && !isPinnedImage(entry.image)) {
      ctx.addIssue({
        code: "custom",
        path: ["image"],
        message: "image needs a pinned tag other than latest, or a digest",
      });
    }
  });

export const sidecarEntryZod = z.discriminatedUnion("kind", [
  googleIapEntryZod,
  headerEntryZod,
  customEntryZod,
]);

export const sidecarsFileZod = z.record(
  z
    .string()
    .regex(
      SIDECAR_NAME_PATTERN,
      "sidecar names are 1-24 lowercase letters, digits and hyphens, starting with a letter",
    ),
  sidecarEntryZod,
  {
    error: (issue) =>
      issue.code === "invalid_key"
        ? issue.issues.map((inner) => inner.message).join("; ")
        : undefined,
  },
);

export type SidecarEntry = z.infer<typeof sidecarEntryZod>;
export type GoogleIapEntry = z.infer<typeof googleIapEntryZod>;
export type HeaderEntry = z.infer<typeof headerEntryZod>;
export type CustomEntry = z.infer<typeof customEntryZod>;
export type SidecarsFile = z.infer<typeof sidecarsFileZod>;
