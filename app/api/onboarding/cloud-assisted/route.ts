import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import {
  capabilities,
  contactUpdateSchema,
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
    const rows = data ?? [];
    // A consulta do cliente usa apenas IDs já autorizados por RLS e não devolve telefones.
    const { data: contactRows, error: contactError } = await createAdminClient().rpc(
      "list_cloud_assisted_whatsapps", { p_request_ids: rows.map((row) => row.id) },
    );
    if (contactError) return failure("assisted_service_unavailable", 503);
    const savedContacts = new Set<string>((contactRows ?? []).map(
      (contact: { request_id: string }) => String(contact.request_id),
    ));
    const requests = await Promise.all(
      rows.map(async (row) => {
        if (!row.camera_id) return { ...publicRequest(row, null, null), contactProvided: savedContacts.has(row.id) };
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
        return {
          ...publicRequest(
            row,
            readiness.error ? null : readiness.data,
            entitlement.error ? null : entitlement.data,
            image.error ? null : (image.data?.captured_at ?? null),
          ),
          contactProvided: savedContacts.has(row.id),
        };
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
    if (!actor.user.email_confirmed_at) return failure("email_confirmation_required", 403);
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
    if (body.contactWhatsapp && body.contactConsent === true) {
      const { error: contactError } = await admin.rpc("save_cloud_assisted_whatsapp", {
        p_request_id: data.id, p_actor_id: actor.user.id, p_whatsapp_e164: body.contactWhatsapp,
      });
      if (contactError) {
        console.error("[cloud-assisted] contact save failed:", contactError.code);
        // O pedido já existe; a interface retoma o pedido e permite registrar o contato.
        return failure("contact_unavailable", 503);
      }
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

/** Atualiza somente o WhatsApp do próprio pedido para clientes que já solicitaram conexão. */
export async function PATCH(request: Request) {
  if (!isCloudAssistedBackendActive()) return failure("assisted_service_disabled", 404);
  if (!sameOrigin(request)) return failure("invalid_origin", 403);
  try {
    const actor = await principal();
    if (actor.response) return actor.response;
    let body: ReturnType<typeof contactUpdateSchema.parse>;
    try {
      body = await readBody(request, contactUpdateSchema);
    } catch {
      return failure("invalid_request", 400);
    }
    const { error } = await createAdminClient().rpc("save_cloud_assisted_whatsapp", {
      p_request_id: body.requestId,
      p_actor_id: actor.user.id,
      p_whatsapp_e164: body.contactWhatsapp,
    });
    if (error) return error.message.includes("not_authorized")
      ? failure("not_authorized", 403)
      : failure("contact_unavailable", 503);
    return reply({ ok: true, contactProvided: true });
  } catch {
    return failure("assisted_service_unavailable", 503);
  }
}
