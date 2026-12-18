import { createAdminClient } from "@/src/lib/supabase/admin";
import { config, denied } from "@/src/video-audit/config";
import { exchange } from "@/src/video-audit/oauth";

export async function POST(req: Request) {
  const cfg = config(req);
  if (!cfg) return denied(404);
  try {
    return await exchange(req, cfg, createAdminClient());
  } catch {
    return denied(400, "invalid_request");
  }
}
