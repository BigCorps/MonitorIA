import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectCredentialHash, protectInstallationEnabled, protectInstallationTokenPattern } from "@/src/protect/installation";

const input = z.object({ device: z.string().uuid() });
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
    const { data, error } = await createAdminClient().rpc("protect_begin_site_demo", {
      p_token_hash: protectCredentialHash("installation", token),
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
