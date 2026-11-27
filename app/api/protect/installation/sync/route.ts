import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectCredentialHash, protectInstallationPreviewEnabled, protectInstallationTokenPattern } from "@/src/protect/installation";
import { protectInventoryInput } from "@/src/protect/inventory";

export const runtime = "nodejs";
const maxBytes = 640 * 1024;
const reply = (data: object, status: number) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

async function readInventory(request: Request) {
  const length = Number(request.headers.get("content-length"));
  if (!request.body || !Number.isInteger(length) || length < 2 || length > maxBytes) return;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(length);
  let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("inventory_body_deadline")), 3000);
  });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), deadline]);
      if (part.done) break;
      if (part.value.byteLength > length - bytes) throw new Error("inventory_body_length");
      buffer.set(part.value, bytes);
      bytes += part.value.byteLength;
    }
    if (bytes === length) return protectInventoryInput.safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)));
  } catch {
    void reader.cancel().catch(() => {});
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  if (!protectInstallationPreviewEnabled()) return reply({ error: "not_found" }, 404);
  const bearer = request.headers.get("authorization");
  const token = bearer?.startsWith("Bearer ") ? bearer.slice(7) : "";
  if (!protectInstallationTokenPattern.test(token)) return reply({ error: "unauthorized" }, 401);
  const input = await readInventory(request);
  if (!input?.success) return reply({ error: "invalid_inventory" }, 400);
  const { site_id, sequence, captured_at, network, complete, devices, removed_ids, events } = input.data;
  try {
    const { data, error } = await createAdminClient().rpc("protect_sync_with_events", {
      p_hash: protectCredentialHash("installation", token), p_sequence: sequence, p_site: site_id,
      p_captured_at: captured_at, p_network: network, p_complete: complete, p_devices: devices, p_removed: removed_ids, p_events: events,
    });
    if (error) return reply({ error: "sync_unavailable" }, 503);
    if (!data || typeof data !== "object") return reply({ error: "unauthorized" }, 401);
    return reply(data, 200);
  } catch { return reply({ error: "sync_unavailable" }, 503); }
}
