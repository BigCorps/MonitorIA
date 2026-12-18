import { createAdminClient } from "@/src/lib/supabase/admin";
import { config, denied, discoveryOnlyChallenge } from "@/src/video-audit/config";
import { serve } from "@/src/video-audit/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handle(req: Request) {
  const cfg = config(req);
  if (!cfg) return discoveryOnlyChallenge(req) ?? denied(404);
  try {
    return await serve(req, cfg, createAdminClient());
  } catch {
    return denied(503, "temporarily_unavailable");
  }
}
export const GET = handle;
export const POST = handle;
