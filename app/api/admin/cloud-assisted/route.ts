import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { failure, principal, reply } from "@/src/cloud-assisted/http";
import { createAdminClient } from "@/src/lib/supabase/admin";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Real operator queue; no email/Slack side effects and no credentials. */
export async function GET() {
  if (!isCloudAssistedBackendActive()) return failure("assisted_service_disabled", 404);
  try {
    const actor = await principal(true);
    if (actor.response) return actor.response;
    const { data, error } = await createAdminClient()
      .from("cloud_assisted_requests")
      .select(
        "id,organization_id,site_id,mode,protocol,state,reason,revision,camera_id,agent_id,created_at,updated_at",
      )
      .order("updated_at", { ascending: true })
      .limit(100);
    if (error) return failure("assisted_service_unavailable", 503);
    return reply({ ok: true, requests: data });
  } catch {
    return failure("assisted_service_unavailable", 503);
  }
}
