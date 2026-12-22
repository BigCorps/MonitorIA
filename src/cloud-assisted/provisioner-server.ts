import { autoRegistryEnabled } from "@/src/lib/ordinary-auto-registry";
import { randomUUID } from "node:crypto";
import { sealRtspSource } from "@/src/cloud-assisted/rtsp-source-seal";
import { z } from "zod";
import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { failure, reply } from "@/src/cloud-assisted/http";
import {
  completionSchema,
  deliveryMac,
  JOB_TTL_SECONDS,
  provisionerConfig,
  signJob,
  verifyJob,
  verifyVmRequest,
  type JobEnvelope,
} from "@/src/cloud-assisted/provisioner-protocol";
import { generatePairingCode, hashPairingCode } from "@/src/lib/agent-security";
import { isInternalOperatorEmail } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;
type Config = NonNullable<ReturnType<typeof provisionerConfig>>;
export type ProvisionerDeps = { admin: () => Admin; config: () => Config | null; active: () => boolean };
export const defaultDeps: ProvisionerDeps = {
  admin: createAdminClient,
  config: () => provisionerConfig(),
  active: () => isCloudAssistedBackendActive(),
};

const MAX_VM_BODY = 8192;

async function readRaw(request: Request, limit: number) {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** Autentica a VM por HMAC antes de qualquer acesso ao banco. */
async function authenticateVm(request: Request, expectedPath: string, deps: ProvisionerDeps) {
  if (!deps.active()) return { response: failure("assisted_service_disabled", 404) } as const;
  const config = deps.config();
  if (!config) return { response: failure("provisioner_disabled", 404) } as const;
  const path = new URL(request.url).pathname;
  if (request.method !== "POST" || path !== expectedPath) return { response: failure("invalid_request", 400) } as const;
  const body = await readRaw(request, MAX_VM_BODY);
  if (!body) return { response: failure("invalid_request", 413) } as const;
  const auth = verifyVmRequest({ method: request.method, path, headers: request.headers, body }, config.secret, config.vmId);
  if (!auth) return { response: failure("not_authorized", 401) } as const;
  return { config, auth, body } as const;
}

function rpcCode(message: string | undefined) {
  if (message?.includes("replayed_request")) return failure("not_authorized", 401);
  return failure("provisioner_unavailable", 503);
}

async function failJob(admin: Admin, vmId: string, jobId: string, errorCode: string) {
  await admin.rpc("complete_cloud_provisioner_job", {
    p_vm_id: vmId, p_nonce: null, p_job_id: jobId, p_ok: false, p_error_code: errorCode, p_result: {},
  });
}

const prepareErrors: Record<string, string> = {
  revision_conflict: "job_rejected", invalid_transition: "job_rejected", installation_not_empty: "installation_mismatch",
  protocol_unsupported: "job_rejected", not_authorized: "job_rejected",
};

export async function handleClaim(request: Request, deps: ProvisionerDeps = defaultDeps) {
  try {
    const vm = await authenticateVm(request, "/api/internal/cloud-provisioner/claim", deps);
    if (vm.response) return vm.response;
    const admin = deps.admin();
    const { data, error } = await admin.rpc("claim_cloud_provisioner_job", { p_vm_id: vm.config.vmId, p_nonce: vm.auth.nonce });
    if (error) return rpcCode(error.message);
    const job = data?.job as null | {
      id: string; operation: string; expectedRevision: number | null; createdBy: string;
      installationId: string | null; envelope: JobEnvelope; signature: string; requestId: string;
    };
    if (!job) return reply({ job: null });
    // Defesa contra adulteração direta no banco: o envelope precisa ter a assinatura da Vercel
    // e TODAS as colunas usadas abaixo precisam coincidir com o que foi assinado.
    const e = job.envelope;
    if (!verifyJob(e, job.signature, vm.config.secret) || e.jobId !== job.id || e.vmId !== vm.config.vmId
      || e.requestId !== job.requestId || e.createdBy !== job.createdBy || e.expectedRevision !== job.expectedRevision
      || (!["provision_rtmp_link", "provision_rtsp_pull"].includes(e.operation) && e.installationId !== job.installationId)) {
      await failJob(admin, vm.config.vmId, job.id, "job_rejected");
      return reply({ job: null });
    }
    // O operador que enfileirou precisa continuar autorizado no momento da execução.
    const operator = await admin.auth.admin.getUserById(e.createdBy);
    const user = operator.data?.user;
    if (operator.error || !user?.email_confirmed_at || !isInternalOperatorEmail(user.email)) {
      await failJob(admin, vm.config.vmId, job.id, "job_rejected");
      return reply({ job: null });
    }
    if (!["provision_rtmp_link", "provision_rtsp_pull"].includes(e.operation)) {
      return reply({ job: { envelope: e, signature: job.signature, installationId: e.installationId,
        delivery: deliveryMac(e.jobId, e.installationId, null, vm.config.secret) } });
    }
    // Código de pareamento: gerado agora, só o hash vai ao banco, o valor só segue no TLS para a VM.
    const pairingCode = generatePairingCode();
    const prepared = await admin.rpc("manage_cloud_assisted_onboarding", {
      p_request_id: e.requestId, p_actor_id: e.createdBy, p_revision: e.expectedRevision,
      p_action: "prepare", p_agent_id: null, p_camera_id: null, p_verified: false, p_reason: null,
      p_code_hash: hashPairingCode(pairingCode),
    });
    const installationId = prepared.data?.installationId;
    if (prepared.error || typeof installationId !== "string") {
      const code = Object.entries(prepareErrors).find(([key]) => prepared.error?.message.includes(key))?.[1] ?? "internal";
      await failJob(admin, vm.config.vmId, job.id, code);
      return reply({ job: null });
    }
    return reply({ job: { envelope: e, signature: job.signature, installationId, pairingCode,
      delivery: deliveryMac(e.jobId, installationId, pairingCode, vm.config.secret) } });
  } catch {
    return failure("provisioner_unavailable", 503);
  }
}

export async function handleComplete(request: Request, deps: ProvisionerDeps = defaultDeps) {
  try {
    const vm = await authenticateVm(request, "/api/internal/cloud-provisioner/complete", deps);
    if (vm.response) return vm.response;
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.from(vm.body).toString("utf8"));
    } catch {
      return failure("invalid_request", 400);
    }
    // Resultado fora do esquema não pode deixar o job preso em "claimed" (fila serial por VM):
    // registra falha genérica sem persistir nada do conteúdo recebido.
    const parsed = completionSchema.safeParse(raw);
    const jobId = parsed.success ? parsed.data.jobId : z.object({ jobId: z.string().uuid() }).safeParse(raw).data?.jobId;
    if (!jobId) return failure("invalid_request", 400);
    const { error } = await deps.admin().rpc("complete_cloud_provisioner_job", {
      p_vm_id: vm.config.vmId, p_nonce: vm.auth.nonce, p_job_id: jobId, p_ok: parsed.success ? parsed.data.ok : false,
      p_error_code: !parsed.success ? "internal" : parsed.data.ok ? null : parsed.data.errorCode,
      p_result: parsed.success ? parsed.data.result ?? {} : {},
    });
    if (error) return error.message.includes("job_not_claimed") ? failure("job_not_claimed", 409) : rpcCode(error.message);
    return reply({ ok: true });
  } catch {
    return failure("provisioner_unavailable", 503);
  }
}

/** Monta e assina o envelope; a RPC revalida pedido, organização, VM e revisão. */
export async function enqueueOperatorJob(
  admin: Admin,
  config: Config,
  actorId: string,
  requestId: string,
  body: { operation: JobEnvelope["operation"]; revision?: number; recipientPublicKey?: string; sourceUrl?: string },
) {
  const { data: row, error } = await admin.from("cloud_assisted_requests")
    .select("id,organization_id,revision").eq("id", requestId).maybeSingle();
  if (error) return { error: "provisioner_unavailable" } as const;
  if (!row) return { error: "request_not_found" } as const;
  let installationId: string | null = null;
  if (!["provision_rtmp_link", "provision_rtsp_pull"].includes(body.operation)) {
    const installation = await admin.rpc("cloud_assisted_installation_for_request", { p_request_id: requestId });
    if (installation.error) return { error: "provisioner_unavailable" } as const;
    if (typeof installation.data !== "string") return { error: "installation_not_prepared" } as const;
    installationId = installation.data;
  }
  const issuedAt = Math.floor(Date.now() / 1000);
  const jobId = randomUUID();
  let sealedSource: ReturnType<typeof sealRtspSource> | undefined;
  if (body.operation === "provision_rtsp_pull") {
    if (process.env.MONITORIA_CLOUD_RTSP_ENABLED !== "true") return { error: "rtsp_disabled" } as const;
    try {
      sealedSource = sealRtspSource(body.sourceUrl, config.secret, jobId, requestId);
    } catch {
      return { error: "invalid_rtsp_source" } as const;
    }
  }
  const envelope: JobEnvelope = {
    v: 1, jobId, vmId: config.vmId, requestId, organizationId: String(row.organization_id),
    installationId, createdBy: actorId,
    expectedRevision: ["provision_rtmp_link", "provision_rtsp_pull"].includes(body.operation) ? body.revision ?? null : null,
    operation: body.operation,
    args: body.operation === "reveal_link" ? { recipientPublicKey: String(body.recipientPublicKey) } :
      body.operation === "provision_rtsp_pull" && sealedSource ? { sealedSource } : {},
    issuedAt, expiresAt: issuedAt + JOB_TTL_SECONDS,
  };
  const signature = signJob(envelope, config.secret);
  const { data, error: rpcError } = await admin.rpc("enqueue_cloud_provisioner_job", {
    p_job_id: envelope.jobId, p_request_id: requestId, p_actor_id: actorId, p_vm_id: config.vmId,
    p_operation: body.operation, p_expected_revision: envelope.expectedRevision,
    p_envelope: envelope, p_signature: signature, p_expires_at: new Date(envelope.expiresAt * 1000).toISOString(),
  });
  if (rpcError) {
    for (const code of ["revision_conflict", "invalid_transition", "protocol_unsupported", "job_already_active", "provisioner_busy", "request_not_found"]) {
      if (rpcError.message.includes(code)) return { error: code } as const;
    }
    return { error: "provisioner_unavailable" } as const;
  }
  return { jobId: String(data?.jobId ?? envelope.jobId) } as const;
}


// Same root-only VM HMAC boundary and nonce protection as provisioning.
// No raw broker key, media, paths or external credentials accepted.
const ordinaryReady = z.object({
  installationId: z.string().uuid(), organizationId: z.string().uuid(),
  agentId: z.string().uuid(), cameraId: z.string().uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const ordinaryReport = z.object({ ready: z.array(ordinaryReady).max(20) }).strict()
  .refine(v => new Set(v.ready.map(x => x.cameraId)).size === v.ready.length);

export async function handleOrdinaryReconcile(request: Request, deps: ProvisionerDeps = defaultDeps) {
  if (!autoRegistryEnabled()) return failure("provisioner_disabled", 404);
  try {
    const vm = await authenticateVm(request, "/api/internal/cloud-provisioner/ordinary", deps);
    if (vm.response) return vm.response;
    let raw: unknown;
    try { raw = JSON.parse(Buffer.from(vm.body).toString("utf8")); }
    catch { return failure("invalid_request", 400); }
    const report = ordinaryReport.safeParse(raw);
    if (!report.success) return failure("invalid_request", 400);
    const { data, error } = await deps.admin().rpc("ordinary_auto_reconcile", {
      p_vm: vm.config.vmId, p_nonce: vm.auth.nonce, p_ready: report.data.ready,
    });
    if (error) return rpcCode(error.message);
    return reply({ candidates: data ?? [] });
  } catch { return failure("provisioner_unavailable", 503); }
}
