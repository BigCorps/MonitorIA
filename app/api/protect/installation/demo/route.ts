import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectCredentialHash, protectInstallationEnabled, protectInstallationTokenPattern } from "@/src/protect/installation";

const legacy = z.object({ device: z.string().uuid() }).strict();
const current = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), device: z.string().uuid(), request_id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("finish"), session_id: z.string().uuid(), completed: z.boolean() }).strict(),
]);
const input = z.union([current, legacy]);
const reply = (result: string, status: number) => Response.json(
  result === "started" ? { result, duration_seconds: 300 } : { result },
  { status, headers: { "Cache-Control": "no-store" } },
);

export async function POST(request: Request) {
  if (!protectInstallationEnabled()) return reply("not_found", 404);
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
  if (!protectInstallationTokenPattern.test(token)) return reply("unauthorized", 401);
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) return reply("invalid_device", 400);

  try {
    const database = createAdminClient();
    const hash = protectCredentialHash("installation", token);
    if ("action" in body.data) {
      const operation = body.data;
      const { data, error } = await database.rpc("protect_manage_demo_session", {
        p_token_hash: hash, p_action: operation.action,
        p_device: operation.action === "start" ? operation.device : null,
        p_session: operation.action === "finish" ? operation.session_id : operation.request_id,
        p_completed: operation.action === "finish" && operation.completed,
      });
      return error || !data ? reply("unavailable", 503) : Response.json(data, {
        status: data.result === "unauthorized" ? 401 : 200, headers: { "Cache-Control": "no-store" },
      });
    }
    const { data, error } = await database.rpc("protect_begin_site_demo", {
      p_token_hash: hash,
      p_device: body.data.device,
    });
    if (error) return reply("unavailable", 503);
    if (data === "unauthorized") return reply(data, 401);
    if (data === "started" || data === "device_pending" || data === "subscription_active" || data === "demo_used") {
      return reply(data, 200);
    }
    return reply("unavailable", 503);
  } catch { return reply("unavailable", 503); }
}
