import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";
import type { VipMosaicInstallation, VipMosaicMediaLabel, VipMosaicMediaManifest } from "./installation.js";

type LocalAsset = { label: VipMosaicMediaLabel; path: string; capturedAt: string };
type Client = Pick<VipMosaicInstallation, "prepareMedia" | "confirmMedia">;

function deliveryReceipt(data: Record<string, unknown>) {
  if (data.state !== "delivered" || (data.eventId !== null && typeof data.eventId !== "string")) {
    throw new Error("vip_media_confirmation_invalid");
  }
  return { delivered: true as const, eventId: data.eventId };
}

/** Keep source files and the event queue intact until this returns a receipt. */
export async function deliverVipMosaicMedia(input: {
  storage: { root: string; restricted: boolean };
  installation: Client;
  batchId: string;
  eventId: string;
  assets: readonly LocalAsset[];
  signal?: AbortSignal;
}) {
  if (!input.storage.restricted || input.assets.length < 2 || input.assets.length > 4 ||
      new Set(input.assets.map((asset) => asset.label)).size !== input.assets.length) {
    throw new Error("vip_media_invalid_assets");
  }
  const root = await realpath(input.storage.root);
  const manifest: VipMosaicMediaManifest = [];
  const files = new Map<VipMosaicMediaLabel, Blob>();
  for (const { label, path: file, capturedAt } of input.assets) {
    const resolved = await realpath(file);
    const relative = path.relative(root, resolved);
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("vip_media_outside_queue");
    }
    const blob = await openAsBlob(resolved, { type: label === "clip" ? "video/mp4" : "image/jpeg" });
    if (blob.size < 1 || blob.size > (label === "clip" ? 100 : 2) * 1024 * 1024) throw new Error("vip_media_invalid_size");
    const hash = createHash("sha256");
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        input.signal?.throwIfAborted();
        const chunk = await reader.read();
        if (chunk.done) break;
        hash.update(chunk.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
    manifest.push({ label, capturedAt, bytes: blob.size, sha256: hash.digest("hex") });
    files.set(label, blob);
  }

  const response = await input.installation.prepareMedia(input.batchId, input.eventId, manifest, input.signal);
  if (response.state === "delivered") return deliveryReceipt(response);
  if (response.state !== "ready" || !Array.isArray(response.tickets) || response.tickets.length !== files.size ||
      new Set(response.tickets.map((ticket) => ticket?.label)).size !== files.size) {
    throw new Error("vip_media_tickets_invalid");
  }
  for (const ticket of response.tickets) {
    const blob = files.get(ticket.label);
    if (!blob || ticket.mime !== blob.type) throw new Error("vip_media_tickets_invalid");
    if (ticket.url === null) continue;
    if (typeof ticket.url !== "string") throw new Error("vip_media_tickets_invalid");
    const url = new URL(ticket.url);
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) || url.username || url.password || url.hash) {
      throw new Error("vip_media_ticket_origin_invalid");
    }
    const timeout = AbortSignal.timeout(300_000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    const uploaded = await fetch(url, { method: "PUT", body: blob, signal, redirect: "error",
      headers: { "content-type": blob.type, "cache-control": "max-age=3600", "x-upsert": "false" } });
    await uploaded.body?.cancel();
    if (!uploaded.ok && uploaded.status !== 409) throw new Error("vip_media_upload_unavailable");
  }
  return deliveryReceipt(await input.installation.confirmMedia(input.batchId, input.eventId, input.signal));
}
