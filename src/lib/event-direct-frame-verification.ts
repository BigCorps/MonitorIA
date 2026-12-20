import { createHash } from "node:crypto";
import { z } from "zod";
import { DirectFrameSchema, type DirectFrameManifest } from "./event-ingestion-frame-contract";

const scopeSchema = z.object({
  organizationId: z.string().uuid(),
  cameraId: z.string().uuid(),
  agentId: z.string().uuid(),
  eventId: z.string().uuid(),
  grantId: z.string().uuid(),
}).strict();

export type DirectGrantScope = z.infer<typeof scopeSchema>;

/** The server derives the path from its own authenticated, persisted grant;
 * never accept a path or URL supplied by the calling Agent. */
export function directFrameStagingPath(rawScope: DirectGrantScope, rawFrame: DirectFrameManifest) {
  const scope = scopeSchema.parse(rawScope);
  const frame = DirectFrameSchema.parse(rawFrame);
  return [
    scope.organizationId, scope.cameraId, scope.agentId, scope.eventId, scope.grantId,
    frame.label + "-" + frame.sha256 + ".jpg",
  ].join("/");
}

/** A successful verification is NOT an ACK. The storage object still needs
 * immutable identity, a durable canonical copy, scoped admission and manifest.
 * The caller must use a bounded, trusted Storage read (not caller-supplied URLs). */
export function verifyDirectFrameBytes(rawFrame: DirectFrameManifest, bytes: Uint8Array, contentType: string) {
  const frame = DirectFrameSchema.parse(rawFrame);
  if (contentType.split(";")[0]?.trim().toLowerCase() !== "image/jpeg" ||
      bytes.length !== frame.byteSize ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8 ||
      bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9 ||
      createHash("sha256").update(bytes).digest("hex") !== frame.sha256) {
    throw new Error("direct_event_frame_invalid");
  }
}
