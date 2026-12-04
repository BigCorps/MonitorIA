import sharp from "sharp";
import { z } from "zod";
import { minimumTileHeight, minimumTileWidth } from "../../agent/src/vip-mosaic/tile-detection";
import { mosaicCropBounds } from "../../agent/src/vip-mosaic/layout";
import type { MosaicDraftChange, MosaicOnboardingStatus } from "./vip-mosaic-onboarding-contract";
import { readVipMosaicBody } from "./vip-mosaic-pairing";

const uuid = z.string().uuid();
const edge = z.number().finite().min(0).max(1);
const rect = z.object({ left: edge, top: edge, right: edge, bottom: edge }).strict()
  .refine((r) => r.right > r.left && r.bottom > r.top);
const cleanText = (limit: number) => z.string().trim().max(limit).refine((s) => !/[\u0000-\u001f\u007f]/u.test(s));
const selection = z.object({
  action: z.literal("selection"), previousRevision: uuid.nullable(), imageId: uuid, confirmedSource: z.literal(true).optional(),
  tiles: z.array(z.object({ id: uuid, rect }).strict()).min(1).max(64),
}).strict();
const names = z.object({
  action: z.literal("names"), previousRevision: uuid,
  tiles: z.array(z.object({ id: uuid, name: cleanText(100).pipe(z.string().min(1)), context: cleanText(240) }).strict()).min(1).max(64),
}).strict();

type Result<T> = PromiseLike<{ data: T | null; error: unknown }>;

export type MosaicOnboardingBackend = {
  session(): Promise<{ organizationId: string; role: string } | null>;
  read(organizationId: string): Result<MosaicOnboardingStatus>;
  image(organizationId: string, installation: string): Result<{ jpeg: string; previewId: string }>;
  activate?(organizationId: string, revision: string): Result<boolean>;
  publish?(organizationId: string, revision: string): Result<boolean>;
  save(organizationId: string, mutation: Exclude<MosaicDraftChange, { action: "publish" | "activate" }>, dimensions: { width: number; height: number } | null): Result<boolean>;
};

export async function serveVipMosaicOnboarding(request: Request, backend: MosaicOnboardingBackend) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const respond = (status: number, reason?: string) => reason
    ? Response.json({ reason }, { status, headers }) : new Response(null, { status, headers });
  const url = new URL(request.url);
  if (url.search || !["GET", "POST"].includes(request.method)) return respond(400);
  if (request.method === "POST" && (request.headers.get("origin") !== url.origin ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json")) return respond(403);
  try {
    const session = await backend.session();
    if (!session || !["owner", "admin"].includes(session.role)) return respond(403);
    const state = await backend.read(session.organizationId);
    if (state.error) return respond(503);
    if (!state.data) return respond(404);
    if (request.method === "GET") return Response.json(state.data, { headers });

    const bytes = await readVipMosaicBody(request, 96 * 1024);
    if (!bytes) return respond(400);
    let raw: unknown;
    try { raw = JSON.parse(bytes.toString("utf8")); } catch { return respond(400); }
    const parsed = z.discriminatedUnion("action", [selection, names, z.object({ action: z.literal("activate"), previousRevision: uuid }).strict(), z.object({ action: z.literal("publish"), previousRevision: uuid }).strict()]).safeParse(raw);
    if (!parsed.success) return respond(400);
    const change = parsed.data;
    if (change.action === "activate") {
      if (!backend.activate || change.previousRevision !== state.data.draft?.revision) return respond(409, "revision_changed");
      const result = await backend.activate(session.organizationId, change.previousRevision);
      if (result.error) return respond(503);
      if (!result.data) return respond(409, "operation_unavailable");
      const updated = await backend.read(session.organizationId);
      return updated.data && !updated.error ? Response.json(updated.data, { headers }) : respond(503);
    }
    if (change.action === "publish") {
      if (!backend.publish || change.previousRevision !== state.data.draft?.revision || state.data.draft.stage !== "review") {
        return respond(409, "revision_changed");
      }
      const result = await backend.publish(session.organizationId, change.previousRevision);
      if (result.error) return respond(503);
      if (!result.data) return respond(409, "capture_unavailable");
      const updated = await backend.read(session.organizationId);
      return updated.data && !updated.error ? Response.json(updated.data, { headers }) : respond(503);
    }
    if (new Set(change.tiles.map((tile) => tile.id)).size !== change.tiles.length) return respond(400);
    if (change.action === "selection" && change.tiles.some(({ rect: tile }, index) =>
      change.tiles.slice(0, index).some(({ rect: other }) =>
        Math.min(tile.right, other.right) > Math.max(tile.left, other.left) &&
        Math.min(tile.bottom, other.bottom) > Math.max(tile.top, other.top)))) return respond(400);
    if (!state.data.installation || state.data.cameras.length && !state.data.draft) return respond(409, "configuration_unavailable");
    if (change.tiles.length > state.data.cameraLimit) return respond(409, "camera_limit");
    const previousRevision = state.data.draft?.revision ?? null;
    if (change.previousRevision !== previousRevision) return respond(409, "revision_changed");
    let dimensions = null;
    if (change.action === "selection") {
      if (state.data.synchronization?.previewNeedsConfirmation && !change.confirmedSource) return respond(409, "source_confirmation_required");
      if (state.data.capture !== "available") return respond(409, "capture_unavailable");
      if (state.data.previewId !== change.imageId) return respond(409, "image_changed");
      const asset = await backend.image(session.organizationId, state.data.installation);
      if (asset.error) return respond(503);
      if (!asset.data || asset.data.previewId !== change.imageId) return respond(409, "image_changed");
      const { width, height, format } = await sharp(Buffer.from(asset.data.jpeg, "base64"), { limitInputPixels: 960 * 540 }).metadata();
      if (!width || !height || format !== "jpeg") return respond(409, "invalid_image");
      dimensions = { width, height };
      for (const tile of change.tiles) {
        const bounds = mosaicCropBounds(tile.rect, width, height);
        if (bounds.width < minimumTileWidth || bounds.height < minimumTileHeight) return respond(400);
      }
    } else {
      const expected = new Set(state.data.draft?.tiles.map(({ id }) => id));
      if (expected.size !== change.tiles.length || !change.tiles.every(({ id }) => expected.has(id))) return respond(409, "revision_changed");
    }
    const saved = await backend.save(session.organizationId, change, dimensions);
    if (saved.error) return respond(503);
    if (!saved.data) return respond(409, "configuration_changed");
    const updated = await backend.read(session.organizationId);
    return updated.data && !updated.error ? Response.json(updated.data, { headers }) : respond(503);
  } catch { return respond(503); }
}
