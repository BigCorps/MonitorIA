import { agentAuthFailure } from "@/src/lib/agent-auth-availability";
import { measured } from "@/src/lib/origin-meter-5a";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateAgent } from "@/src/lib/agent-auth";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FingerprintHashSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/);

const HeartbeatSchema = z.object({
  version: z.string().trim().max(80).optional(),
  platform: z.string().trim().max(80).optional(),
  architecture: z.string().trim().max(80).optional(),
  cpuPercent: z.number().min(0).max(100).optional(),
  memoryBytes: z.number().int().nonnegative().optional(),
  diskFreeBytes: z.number().int().nonnegative().optional(),
  queuedEvents: z
    .number()
    .int()
    .nonnegative()
    .max(1_000_000)
    .default(0),
  metadata: z.record(z.unknown()).optional(),
  recoveryReceipt: z.object({id:z.string().uuid(),result:z.enum(["accepted","deferred","rejected","interrupted"])}).strict().optional(),
});

function fingerprintFromMetadata(
  metadata: Record<string, unknown> | undefined,
) {
  const value = metadata?.installationFingerprintHash;
  if (value === undefined || value === null || value === "") {
    return null;
  }

  const parsed = FingerprintHashSchema.safeParse(value);
  return parsed.success ? parsed.data : "invalid";
}

export async function POST(request: NextRequest) {
  return measured(6,request,()=>handleMeasured(request));
}

async function handleMeasured(request: NextRequest) {
  const agent = await authenticateAgent(request).catch(agentAuthFailure);
  if (agent instanceof Response) return agent;
  if (!agent) {
    return NextResponse.json(
      { ok: false, error: "invalid_agent_token" },
      { status: 401 },
    );
  }

  let body: z.infer<typeof HeartbeatSchema>;
  try {
    body = HeartbeatSchema.parse(await request.json());
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_request" },
      { status: 400 },
    );
  }

  const nextFingerprint = fingerprintFromMetadata(body.metadata);
  if (nextFingerprint === "invalid") {
    return NextResponse.json(
      { ok: false, error: "invalid_installation_fingerprint" },
      { status: 400 },
    );
  }

  const currentFingerprint = fingerprintFromMetadata(
    agent.metadata as Record<string, unknown>,
  );

  if (
    currentFingerprint &&
    currentFingerprint !== "invalid" &&
    nextFingerprint &&
    currentFingerprint !== nextFingerprint
  ) {
    return NextResponse.json(
      { ok: false, error: "installation_fingerprint_changed" },
      { status: 409 },
    );
  }

  const now = new Date().toISOString();
  const forwardedFor =
    request.headers
      .get("x-forwarded-for")
      ?.split(",")[0]
      ?.trim() || null;
  const supabase = createAdminClient();
  const metadata = {
    ...agent.metadata,
    ...(body.metadata ?? {}),
    ...(currentFingerprint && currentFingerprint !== "invalid"
      ? { installationFingerprintHash: currentFingerprint }
      : nextFingerprint
        ? { installationFingerprintHash: nextFingerprint }
        : {}),
  };

  const { error: updateError } = await supabase
    .from("agents")
    .update({
      status: "online",
      version: body.version ?? undefined,
      platform: body.platform ?? undefined,
      architecture: body.architecture ?? undefined,
      last_heartbeat_at: now,
      last_ip: forwardedFor,
      metadata,
    })
    .eq("id", agent.id);

  if (updateError) {
    console.error(
      "Falha ao atualizar heartbeat do Agent:",
      updateError.message,
    );
    return NextResponse.json(
      { ok: false, error: "heartbeat_failed" },
      { status: 500 },
    );
  }

  const { error: healthError } = await supabase
    .from("agent_health")
    .insert({
      organization_id: agent.organizationId,
      agent_id: agent.id,
      recorded_at: now,
      status: "online",
      cpu_percent: body.cpuPercent ?? null,
      memory_bytes: body.memoryBytes ?? null,
      disk_free_bytes: body.diskFreeBytes ?? null,
      queued_events: body.queuedEvents,
      metadata: body.metadata ?? {},
    });

  if (healthError) {
    console.error(
      "Falha ao registrar saúde do Agent:",
      healthError.message,
    );
  }

  // Only an authenticated PDV installation with a valid cryptographic proof
  // may receive or acknowledge commands. Heartbeat remains functional if the
  // optional command queue is unavailable. A receipt is not proof of recovery.
  let recoveryReceiptId:string|undefined;
  let recoveryCommand:{id:string;kind:string;expiresAt:string}|undefined;
  if(agent.androidMode==="pdv" && agent.installationProved &&
    (body.version==="0.2.23-private" || body.version==="0.2.24-private") && agent.androidAuthorization){
    try {
      const scope={agent_id:agent.id,organization_id:agent.organizationId,site_id:agent.siteId};
      if(body.recoveryReceipt){
        const receipt=body.recoveryReceipt;
        const {data:updated,error}=await supabase.from("android_recovery_commands")
          .update({status:"acknowledged",result:receipt.result,acknowledged_at:now})
          .match(scope).eq("id",receipt.id).eq("status","delivered").select("id").maybeSingle();
        if(!error && updated)recoveryReceiptId=receipt.id;
        else {
          const {data:existing}=await supabase.from("android_recovery_commands").select("id,status,result")
            .match(scope).eq("id",receipt.id).maybeSingle();
          // Expired commands or duplicate receipts may be cleared locally,
          // but a different result never replaces an acknowledged receipt.
          if(existing && (existing.status==="expired" || (existing.status==="acknowledged" && existing.result===receipt.result)))
            recoveryReceiptId=receipt.id;
        }
      }
      await supabase.from("android_recovery_commands").update({status:"expired"})
        .match(scope).in("status",["queued","delivered"]).lte("expires_at",now);
      if(body.metadata?.remoteRecoveryEnabled===true && (!body.recoveryReceipt||recoveryReceiptId)){
        const {data:pending,error}=await supabase.from("android_recovery_commands")
          .select("id,kind,expires_at,status").match(scope).in("status",["queued","delivered"])
          .gt("expires_at",now).order("created_at",{ascending:true}).limit(1).maybeSingle();
        if(!error && pending){
          if(pending.status==="delivered")recoveryCommand={id:pending.id,kind:pending.kind,expiresAt:pending.expires_at};
          else{
            const {data:delivered}=await supabase.from("android_recovery_commands")
              .update({status:"delivered",delivered_at:now}).match(scope).eq("id",pending.id).eq("status","queued")
              .gt("expires_at",now).select("id,kind,expires_at").maybeSingle();
            if(delivered)recoveryCommand={id:delivered.id,kind:delivered.kind,expiresAt:delivered.expires_at};
          }
        }
      }
    }catch{console.warn("android_recovery_queue_unavailable");}
  }
  return NextResponse.json(
    {
      ok: true,
      agentId: agent.id,
      ...(recoveryReceiptId?{recoveryReceiptId}:{}),
      ...(recoveryCommand?{recoveryCommand}:{}),
      serverTime: now,
      installationFingerprintRegistered: Boolean(
        currentFingerprint || nextFingerprint,
      ),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
