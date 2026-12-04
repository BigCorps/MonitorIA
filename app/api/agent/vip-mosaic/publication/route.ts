import { isVipMosaicOperationalReady } from "@/src/lib/vip-mosaic-operational-settings";
import { after } from "next/server";
import { drainVipMosaicOperationalDelivery } from "@/src/lib/vip-mosaic-operational-server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { publishVipMosaicMedia } from "@/src/lib/vip-mosaic-publication";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function POST(request: Request) {
  if (process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true" ||
      process.env.MONITORIA_VIP_MOSAIC_PUBLICATION_ENABLED !== "true") {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const db = createAdminClient();
  return publishVipMosaicMedia(request, {
    async key(agentId) {
      if (!await isVipMosaicOperationalReady(db, agentId)) return null;
      const { data, error } = await db.from("agent_installation_keys").select("key_id,public_key_pem").eq("agent_id", agentId).maybeSingle();
      return error || !data ? null : { agentId, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    },
    async rpc(name, args) {
      const result = await db.rpc(name, args);
      if (name === "commit_vip_mosaic_publication" && !result.error && result.data?.state === "delivered") {
        after(() => drainVipMosaicOperationalDelivery(db));
      }
      return result;
    },
    async ticket(asset) {
      const bucket = db.storage.from(asset.bucket);
      const existing = await bucket.info(asset.path);
      if (existing.data) return null;
      const { data, error } = await bucket.createSignedUploadUrl(asset.path, { upsert: false });
      if (error || !data?.signedUrl) throw new Error("vip_upload_unavailable");
      return data.signedUrl;
    },
    async openAsset(asset, signal) {
      const { data, error } = await db.storage.from(asset.bucket).createSignedUrl(asset.path, 60);
      if (error || !data?.signedUrl) throw new Error("vip_media_unavailable");
      return fetch(data.signedUrl, { signal, cache: "no-store", redirect: "error" });
    },
  });
}
