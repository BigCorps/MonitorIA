import {NextResponse} from "next/server";
import {getPdvPilotAdminScope} from "@/src/pdv-legal/pilot-access";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadIntegrationAssignmentGroups} from "@/src/pdv-legal/integration-assignment";
import {loadIntegrationCaptureSlots} from "@/src/pdv-legal/integration-capture-zones";
import {assessPdvPilotReadiness} from "@/src/pdv-legal/pilot-readiness";
export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) => NextResponse.json(body, {status, headers: {"Cache-Control": "private, no-store"}});
/** Private operator preflight. Does not enable gates, contact the AI provider,
 * read credentials or equate configuration with live operational validation. */
export async function GET() {
  const scope = await getPdvPilotAdminScope();
  if (!scope || process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true" || scope.organizationId !== process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID) return reply({error: "unavailable"}, 404);
  try {
    const db = createAdminClient(), signal = AbortSignal.timeout(8000);
    const [gate, bucket, cameras, accepted] = await Promise.all([
      db.from("pdv_temporal_gates").select("enabled").eq("organization_id", scope.organizationId).abortSignal(signal).maybeSingle(),
      db.storage.getBucket("pdv-temporal-frames"),
      db.from("cameras").select("id").eq("organization_id", scope.organizationId).order("id").limit(32).abortSignal(signal),
      db.from("pdv_temporal_sessions").select("created_at").eq("organization_id", scope.organizationId).order("created_at", {ascending: false}).limit(1).abortSignal(signal),
    ]);
    const assignments = cameras.error ? {} : await loadIntegrationAssignmentGroups(db, scope.organizationId, (cameras.data ?? []).map(c => c.id));
    const slots = await loadIntegrationCaptureSlots(db, scope.organizationId, assignments);
    const input = {schemaAvailable: !gate.error && !accepted.error,
      privateEvidence: !bucket.error && !!bucket.data && bucket.data.public === false,
      backendEnabled: process.env.PDV_TEMPORAL_API_ENABLED === "true",
      organizationEnabled: !gate.error && gate.data?.enabled === true,
      authorizedCameras: Object.keys(slots).filter(id => (slots[id]?.length??0)>0).length,
      providerConfigured: !!process.env.DEEPINFRA_API_KEY?.trim(),
      lastAcceptedAt: accepted.error ? null : accepted.data?.[0]?.created_at ?? null};
    const revision = process.env.VERCEL_GIT_COMMIT_SHA;
    return reply({...assessPdvPilotReadiness(input),
      authorizedCaptureZones:Object.values(slots).reduce((n,s)=>n+s.length,0),
      multiZoneLinuxAgentRequired:Object.values(slots).some(s=>s.length>1),
      deploymentRevision: revision && /^[a-f0-9]{40}$/i.test(revision) ? revision : null});
  } catch { return reply({error: "unavailable"}, 503); }
}
