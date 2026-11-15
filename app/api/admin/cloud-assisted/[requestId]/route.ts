import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { z } from "zod";
import { operationSchema } from "@/src/cloud-assisted/contract";
import {
  failure,
  principal,
  readBody,
  reply,
  rpcFailure,
  sameOrigin,
} from "@/src/cloud-assisted/http";
import { generatePairingCode, hashPairingCode } from "@/src/lib/agent-security";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { provisioningPlan } from "@/src/cloud-assisted/provisioning";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
) {
  if (!isCloudAssistedBackendActive()) return failure("assisted_service_disabled", 404);
  if (!sameOrigin(request)) return failure("invalid_origin", 403);
  try {
    const actor = await principal(true);
    if (actor.response) return actor.response;
    let body: ReturnType<typeof operationSchema.parse>;
    let id: string;
    try {
      id = z
        .string()
        .uuid()
        .parse((await context.params).requestId);
      body = await readBody(request, operationSchema);
    } catch {
      return failure("invalid_request", 400);
    }
    if (body.action === "qualify") {
      const { data, error } = await createAdminClient().rpc(
        "qualify_cloud_assisted_onboarding",
        {
          p_request_id: id,
          p_actor_id: actor.user.id,
          p_revision: body.revision,
          p_protocol: body.protocol,
        },
      );
      if (error) return rpcFailure(error.message);
      return reply({ ok: true, ...data });
    }
    const code = body.action === "prepare" ? generatePairingCode() : null;
    const { data, error } = await createAdminClient().rpc(
      "manage_cloud_assisted_onboarding",
      {
        p_request_id: id,
        p_actor_id: actor.user.id,
        p_revision: body.revision,
        p_action: body.action,
        p_agent_id: body.action === "bind" ? body.agentId : null,
        p_camera_id: body.action === "bind" ? body.cameraId : null,
        p_verified: body.action === "bind",
        p_reason: body.action === "unsupported" ? body.reason : null,
        p_code_hash: code ? hashPairingCode(code) : null,
      },
    );
    if (error) return rpcFailure(error.message);
    return reply({
      ok: true,
      ...data,
      ...(code
        ? {
            pairingCode: code,
            provisioning: provisioningPlan(data.installationId),
          }
        : {}),
    });
  } catch {
    return failure("assisted_service_unavailable", 503);
  }
}
