import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import {
  capabilities,
  idempotencySchema,
  publicRequest,
  requestSchema,
} from "@/src/cloud-assisted/contract";
import {
  failure,
  principal,
  readBody,
  reply,
  rpcFailure,
  sameOrigin,
} from "@/src/cloud-assisted/http";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { deliverCloudAssistedAlert } from "@/src/lib/cloud-assisted-notification";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!isCloudAssistedBackendActive()) return failure("assisted_service_disabled", 404);
  try {
    const actor = await principal();
    if (actor.response) return actor.response;
    // RLS scopes every row to the caller's memberships. No organization from query strings.
    const { data, error } = await actor.db
      .from("cloud_assisted_requests")
      .select(
        "id,organization_id,site_id,mode,protocol,state,reason,revision,camera_id,agent_id,created_at,updated_at",
      )
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return failure("assisted_service_unavailable", 503);
    const requests = await Promise.all(
      (data ?? []).map(async (row) => {
        if (!row.camera_id) return publicRequest(row, null, null);
        const [readiness, entitlement, image] = await Promise.all([
          actor.db.rpc("get_monitoria_trial_readiness", {
            p_organization_id: row.organization_id,
            p_camera_id: row.camera_id,
          }),
          actor.db
            .from("camera_entitlements")
            .select("monitoring_allowed,access_source,reason")
            .eq("organization_id", row.organization_id)
            .eq("camera_id", row.camera_id)
            .maybeSingle(),
          actor.db
            .from("storage_assets")
            .select("captured_at")
            .eq("organization_id", row.organization_id)
            .eq("camera_id", row.camera_id)
            .eq("status", "ready")
            .is("deleted_at", null)
            .in("kind", ["analysis_frame", "event_keyframe"])
            .not("captured_at", "is", null)
            .order("captured_at", { ascending: true })
            .limit(1)
            .maybeSingle(),
        ]);
        return publicRequest(
          row,
          readiness.error ? null : readiness.data,
          entitlement.error ? null : entitlement.data,
          image.error ? null : (image.data?.captured_at ?? null),
        );
      }),
    );
    return reply({ ok: true, capabilities, requests });
  } catch {
    return failure("assisted_service_unavailable", 503);
  }
}
export async function POST(request: Request) {
  if (!isCloudAssistedBackendActive()) return failure("assisted_service_disabled", 404);
  if (!sameOrigin(request)) return failure("invalid_origin", 403);
  try {
    const actor = await principal();
    if (actor.response) return actor.response;
    let body: ReturnType<typeof requestSchema.parse>;
    let key: string;
    try {
      body = await readBody(request, requestSchema);
      key = idempotencySchema.parse(request.headers.get("idempotency-key"));
    } catch {
      return failure("invalid_request", 400);
    }
    const admin = createAdminClient();
    const { data, error } = await admin.rpc(
      "request_cloud_assisted_onboarding",
      {
        p_actor_id: actor.user.id,
        p_site_id: body.siteId,
        p_mode: body.mode,
        p_protocol: body.protocol,
        p_idempotency_key: key,
      },
    );
    if (error) return rpcFailure(error.message);
    // Persist only validated equipment hints, never notes, credentials or source URLs.
    // The RPC has already verified the request belongs to this authenticated owner/admin.
    if (body.equipment) {
      const { error: equipmentError } = await admin.from("cloud_assisted_requests")
        .update({ equipment: body.equipment })
        .eq("id", data.id).eq("email_status", "pending");
      if (equipmentError) console.error("[cloud-assisted] equipment save failed:", equipmentError.code);
    }
    try {
      // One reserved claim per request. Sending failure cannot undo the accepted request;
      // the guarded cron will retry failures without creating duplicate requests.
      await deliverCloudAssistedAlert(data.id);
    } catch {
      console.error("[cloud-assisted] email alert processing failed");
    }
    return reply(
      {
        ok: true,
        receipt: { id: data.id, revision: data.revision },
        capabilities,
      },
      200,
    );
  } catch {
    return failure("assisted_service_unavailable", 503);
  }
}
