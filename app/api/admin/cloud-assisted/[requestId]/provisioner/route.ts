import { z } from "zod";
import { failure, principal, readBody, reply, sameOrigin } from "@/src/cloud-assisted/http";
import { bindingCandidateSchema } from "@/src/cloud-assisted/binding-readiness";
import { operatorJobRequestSchema } from "@/src/cloud-assisted/provisioner-protocol";
import { defaultDeps, enqueueOperatorJob, type ProvisionerDeps } from "@/src/cloud-assisted/provisioner-server";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ requestId: string }> };

async function guard(deps: ProvisionerDeps, context: Context) {
  if (!deps.active()) return { response: failure("assisted_service_disabled", 404) } as const;
  const config = deps.config();
  if (!config) return { response: failure("provisioner_disabled", 404) } as const;
  const actor = await principal(true);
  if (actor.response) return { response: actor.response } as const;
  const id = z.string().uuid().safeParse((await context.params).requestId);
  if (!id.success) return { response: failure("invalid_request", 400) } as const;
  return { config, actor, requestId: id.data } as const;
}

/** Histórico sanitizado dos jobs (sem envelope, assinatura ou segredo em claro). */
export async function GET(_request: Request, context: Context) {
  try {
    const gate = await guard(defaultDeps, context);
    if (gate.response) return gate.response;
    const admin = defaultDeps.admin();
    const [jobs, candidate] = await Promise.all([
      admin.rpc("list_cloud_provisioner_jobs", { p_request_id: gate.requestId }),
      // UUID real da câmera: só pelo banco, limitado a organização + Agent + instalação.
      admin.rpc("cloud_assisted_binding_candidate", { p_request_id: gate.requestId }),
    ]);
    if (jobs.error) return failure("provisioner_unavailable", 503);
    const binding = candidate.error ? null : bindingCandidateSchema.safeParse(candidate.data).data ?? null;
    // Live readiness is independent of the last VM job. Keep the response
    // allowlisted and scope both lookups to the bound camera and organization.
    const row = await admin.from("cloud_assisted_requests")
      .select("state,revision,organization_id,agent_id,camera_id")
      .eq("id", gate.requestId).maybeSingle();
    if (row.error) return failure("provisioner_unavailable", 503);
    if (!row.data) return failure("request_not_found", 404);
    let progress = null;
    if (row.data.camera_id && row.data.agent_id) {
      const [readiness, image] = await Promise.all([
        admin.rpc("get_monitoria_trial_readiness", {
          p_organization_id: row.data.organization_id,
          p_camera_id: row.data.camera_id,
        }),
        admin.from("storage_assets").select("captured_at")
          .eq("organization_id", row.data.organization_id)
          .eq("camera_id", row.data.camera_id)
          .eq("status", "ready").is("deleted_at", null)
          .in("kind", ["analysis_frame", "event_keyframe"])
          .not("captured_at", "is", null)
          .limit(1).maybeSingle(),
      ]);
      if (!readiness.error && !image.error && readiness.data?.agentId === row.data.agent_id) {
        progress = {
          firstImage: Boolean(image.data?.captured_at),
          cameraOnline: readiness.data.cameraOnline === true,
          agentOnline: readiness.data.agentOnline === true && readiness.data.agentHeartbeatRecent === true,
          activeProfile: readiness.data.activeProfile === true,
          ready: readiness.data.ready === true && Boolean(image.data?.captured_at),
        };
      }
    }
    return reply({ ok: true, jobs: jobs.data ?? [], binding,
      request: { state: row.data.state, revision: row.data.revision }, progress });
  } catch {
    return failure("provisioner_unavailable", 503);
  }
}

/** Enfileira uma operação da allowlist. Nenhum comando ou segredo é aceito aqui. */
export async function POST(request: Request, context: Context) {
  if (!defaultDeps.active()) return failure("assisted_service_disabled", 404);
  if (!sameOrigin(request)) return failure("invalid_origin", 403);
  try {
    const gate = await guard(defaultDeps, context);
    if (gate.response) return gate.response;
    let body;
    try {
      body = await readBody(request, operatorJobRequestSchema);
    } catch {
      return failure("invalid_request", 400);
    }
    if (body.operation === "provision_rtsp_pull" && process.env.MONITORIA_CLOUD_RTSP_ENABLED !== "true") {
      return failure("rtsp_disabled", 404);
    }
    const result = await enqueueOperatorJob(defaultDeps.admin(), gate.config, gate.actor.user.id, gate.requestId, body);
    if ("error" in result) {
      const status = result.error === "request_not_found" ? 404 : result.error === "provisioner_unavailable" ? 503 : 409;
      return failure(result.error ?? "provisioner_unavailable", status);
    }
    return reply({ ok: true, jobId: result.jobId }, 202);
  } catch {
    return failure("provisioner_unavailable", 503);
  }
}
