import { z } from "zod";
import { SpacePath } from "./page-agent.js";
import { SpaceId } from "./spaces.js";

const source = { path: SpacePath, spaceId: SpaceId.optional() };
const id = z.string().uuid();
const days = z.number().int().min(1).max(365).optional();
const mode = z.enum(["internal", "email", "link"]);
export const ShareCommand = z.discriminatedUnion("op", [
  z.object({ op: z.literal("describe"), ...source }).strict(),
  z
    .object({
      op: z.literal("create"),
      ...source,
      mode,
      fileId: id,
      recipient: z.number().int().positive().optional(),
      email: z.string().email().optional(),
      message: z.string().max(500),
      days,
    })
    .strict(),
  z.object({ op: z.literal("list") }).strict(),
  z.object({ op: z.literal("action"), id, action: z.enum(["approve", "reject", "revoke", "resend", "rotate", "history", "read", "extend", "download", "preview"]), days }).strict(),
]);
export type ShareCommand = z.infer<typeof ShareCommand>;
const row = z.object({
  id,
  name: z.string(),
  size: z.number(),
  mode,
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  state: z.string(),
  sender: z.string().nullable(),
  target: z.string().nullable(),
  message: z.string(),
  mine: z.boolean(),
  canExtend: z.boolean(),
  review: z.boolean().nullable(),
  incoming: z.boolean().nullable(),
  unread: z.boolean(),
  downloads: z.number(),
  delivery: z.string().nullable(),
});
export type ShareRow = z.infer<typeof row>;
export const ShareResponse = z.object({
  file: z.object({ fileId: id, name: z.string(), sha256: z.string(), size: z.number(), sensitivity: z.string() }).optional(),
  policy: z.object({ external: z.boolean(), links: z.boolean(), domains: z.array(z.string()), maxDays: z.number() }).optional(),
  rows: z.array(row).optional(),
  editor: z.boolean().optional(),
  state: z.string().optional(),
  url: z.string().url().optional(),
  delivery: z.string().nullable().optional(),
  events: z.array(z.object({ at: z.string(), kind: z.string() })).optional(),
});
export type ShareResponse = z.infer<typeof ShareResponse> & { bytes?: string; name?: string };
