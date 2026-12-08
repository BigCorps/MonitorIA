import { temporalSchema, temporalVersion, validTemporal } from "./inference-temporal";
import { isolatedInferencePreview } from "@/src/inference-homolog/preview";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { AuthenticatedAgentCamera } from "@/src/lib/agent-camera";
import { CameraProfileSchema } from "@/src/contracts/camera-profile";
import { inferenceLunaKey, inferenceLunaReason, packetSchema } from "./inference-luna-handoff";
import { reviewSharedReference } from "./inference-shared-reference";
import { makeInferenceEvidenceResolver, runAuthorizedInferenceLuna } from "./inference-luna-runtime";

const uuid = z.string().uuid();
const instant = z.string().datetime({ offset: true });
const plan = z.object({
  ingestionId: uuid, lease: uuid, organizationId: uuid, installationId: z.string(),
  deadlineAt: instant, admittedAt: instant, approvedCalibration: z.unknown(),
  evidenceMode: z.enum(["legacy_jpegs","shared_capture"]),
});
const frameLabel = z.enum(["start", "peak", "end", "extra"]);
const original = z.object({
  id: uuid, camera_id: uuid, organization_id: uuid, source_agent_id: uuid, analysis_job_id: uuid,
  agent_event_id: uuid, capture_session_id: uuid.nullable(), expected_frame_count: z.number().int().min(1).max(4),
  status: z.enum(["hybrid_queued", "hybrid_complete"]), started_at: instant, ended_at: instant,
  analysis_context: z.unknown(),
});
const manifestRow = z.object({
  storage_asset_id: uuid, frame_label: frameLabel, captured_at: instant,
  width: z.number().int().positive().nullable(), height: z.number().int().positive().nullable(),
  content_sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
type Intake = z.infer<typeof original>;

function temporalEnabled() {
  return isolatedInferencePreview() && process.env.MONITORIA_INFERENCE_TEMPORAL_WIRE === "1";
}

export const hybridPublishSchema = z.object({
  ingestionId: uuid, lease: uuid,
  // Reuse the typed Luna context as the canonical minimal local publication.
  // This excludes free text, media bytes and private URLs.
  view: packetSchema.omit({reason:true, idempotencyKey:true, schemaVersion:true}).extend({
    status: z.enum(["observed", "inconclusive"]),
    evidenceMode: z.enum(["legacy_jpegs","shared_capture"]).optional(),
    evidenceAnchors:packetSchema.shape.evidenceAnchors.min(0),
    fallbackState:z.enum(["eligible_for_backend_review","local_only","local_pending"]).optional(),
    temporal:temporalSchema.optional(),
    selectedFrames:z.number().int().min(0).max(1536).optional(),
    fallbackReason: inferenceLunaReason.nullable(),
    calibration: z.array(z.enum(["profile_missing", "framing_review", "ignore_zone", "line_review",
      "polygon_review", "threshold_review"])).max(6),
  }).strict(),
}).strict();

const claimSelection = "id,organization_id,camera_id,source_agent_id,analysis_job_id,agent_event_id,capture_session_id,status,expected_frame_count,started_at,ended_at,analysis_context";
const localRequestId = (ingestionId: string) => "agent-" + ingestionId;

export function hybridAdmissionEnabled(input: AuthenticatedAgentCamera) {
  return process.env.MONITORIA_INFERENCE_HYBRID_ENABLED === "1" && input.agent.installationProved &&
    !input.agent.androidMode && /^(windows|win32|linux)$/i.test(input.agent.platform) &&
    process.env.MONITORIA_INFERENCE_HYBRID_ORGANIZATION_ID === input.camera.organizationId &&
    process.env.MONITORIA_INFERENCE_HYBRID_AGENT_ID === input.agent.id &&
    (process.env.MONITORIA_INFERENCE_HYBRID_CAMERA_IDS ?? "").split(",").includes(input.camera.id);
}

export function stationDigest(authorization: string | null) {
  const matched = authorization?.match(/^Bearer ([a-zA-Z0-9_-]{43})$/);
  return matched ? createHash("sha256").update(matched[1]).digest("hex") : null;
}

const point = z.tuple([z.number().min(0).max(1),z.number().min(0).max(1)]);
const verifiedLine = z.object({ id:z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),from:point,to:point,
  enterSign:z.union([z.literal(-1),z.literal(1)]) }).strict();
const manualOverrides = z.object({
  profileVersion:z.number().int().positive(), width:z.number().int().positive(), height:z.number().int().positive(),
  lines:z.array(verifiedLine).max(16),
}).strict();

export function profileCalibration(frozen: unknown, camera: string, frames: z.infer<typeof manifestRow>[],
  manual?: unknown) {
  const entry = z.object({ profileVersion: z.number().int().positive(), cameraProfile: CameraProfileSchema })
    .safeParse(frozen);
  if (!entry.success || entry.data.cameraProfile.cameraId !== camera ||
      entry.data.cameraProfile.profileVersion !== entry.data.profileVersion) {
    return { flags: ["profile_missing"], rules: {}, profileVersion: null };
  }
  const sizes = new Set(frames.map(frame => frame.width + "x" + frame.height));
  const zones = entry.data.cameraProfile.zones;
  const flags = new Set<string>();
  if (sizes.size !== 1 || frames.some(frame => !frame.width || !frame.height)) flags.add("framing_review");
  if (zones.some(item => item.type === "ignore")) flags.add("ignore_zone");
  const confirmed = manualOverrides.safeParse(manual);
  const lines = confirmed.success && confirmed.data.profileVersion===entry.data.profileVersion &&
    sizes.has(confirmed.data.width+"x"+confirmed.data.height) && sizes.size===1 ? confirmed.data.lines : [];
  if (!lines.length && zones.some(item => item.type === "entry" || item.type === "exit"))
    flags.add("line_review");
  if (zones.some(item => item.type === "service")) flags.add("threshold_review");
  const usable = zones.filter(item => item.type !== "ignore" && item.polygon.length <= 24 && item.polygon.length >= 3);
  if (usable.length > 16 || zones.some(item => item.type !== "ignore" && !usable.includes(item))) flags.add("polygon_review");
  // The source profile has normalized polygons. No directional line or
  // dwell/occupancy thresholds can be recovered from its operational labels.
  const rules = !flags.has("framing_review") && !flags.has("ignore_zone") ? {
    zones: usable.slice(0,16).map(item => ({ id:item.id, polygon:item.polygon.map(point => [point.x,point.y]),
      ...(item.type === "restricted" ? { restricted:true } : {}) })),
    ...(lines.length ? { lines } : {}),
  } : {};
  return { flags:[...flags], rules, profileVersion:entry.data.profileVersion };
}

async function ingestion(admin: SupabaseClient, id: string, org: string) {
  const row = await admin.from("event_ingestions").select(claimSelection)
    .eq("id", id).eq("organization_id", org).maybeSingle();
  if (row.error) throw Error("hybrid_ingestion");
  return original.parse(row.data);
}

async function bindings(admin: SupabaseClient, row: Intake) {
  const result = await admin.from("event_ingestion_frames")
    .select("storage_asset_id,frame_label,captured_at,width,height,content_sha256").eq("ingestion_id", row.id);
  if (result.error) throw Error("hybrid_manifest");
  const rows = z.array(manifestRow).parse(result.data);
  if (rows.length !== row.expected_frame_count) throw Error("hybrid_manifest");
  return rows.sort((a,b)=> Date.parse(a.captured_at) - Date.parse(b.captured_at) || a.frame_label.localeCompare(b.frame_label));
}

function trustedScope(row: Intake, installationId: string) {
  return { organizationId:row.organization_id, cameraId:row.camera_id, eventId:row.agent_event_id,
    analysisJobId:row.analysis_job_id, installationId, hostId:installationId, vmId:null,
    source:"live_agent" as const, publishedRevision:1, mediaConsent:true as const };
}

export async function claimHybrid(admin: SupabaseClient, digest: string) {
  const reply = await admin.rpc("inference_hybrid_claim", { p_digest:digest });
  if (reply.error) throw Error("hybrid_claim");
  if (!reply.data || reply.data.empty === true) return reply.data;
  const claim = plan.parse(reply.data);
  const row = await ingestion(admin, claim.ingestionId, claim.organizationId);
  const manifest = await bindings(admin, row);
  const {approvedCalibration,...publicClaim}=claim;
  const envelope = { ...publicClaim, cameraId:row.camera_id,eventId:row.agent_event_id,
    sessionId:row.capture_session_id, startedAt:row.started_at,endedAt:row.ended_at,requestId:localRequestId(row.id) };
  if (claim.evidenceMode==="shared_capture") {
    const framingConfirmed = manualOverrides.safeParse(approvedCalibration);
    const hasReference = framingConfirmed.success && framingConfirmed.data.width===640 &&
      framingConfirmed.data.height===360 &&
      framingConfirmed.data.profileVersion===(row.analysis_context as {profileVersion?:number}|null)?.profileVersion;
    const colorManifest = manifest.map(frame=>({...frame,width:hasReference ? 640 : null,height:hasReference ? 360 : null}));
    return { ...envelope, calibration:profileCalibration(row.analysis_context,row.camera_id,colorManifest,approvedCalibration),
      clock:"agent_receipt_time", ...(temporalEnabled() ? {temporalContract:temporalVersion} : {}) };
  }
  const calibration = profileCalibration(row.analysis_context,row.camera_id,manifest,approvedCalibration);
  const anchors = manifest.map(frame => ({ requestId:localRequestId(row.id),
    frameId:frame.storage_asset_id, storageAssetId:frame.storage_asset_id }));
  const trusted = { ...trustedScope(row, claim.installationId), stillAuthorized:async () => false };
  const originals = await makeInferenceEvidenceResolver(admin, trusted, anchors)(anchors);
  if (originals.length !== manifest.length || originals.some((frame,i) => frame.sha256!==manifest[i].content_sha256 ||
      Date.parse(frame.capturedAt)!==Date.parse(manifest[i].captured_at))) throw Error("hybrid_original_evidence");
  return { ...envelope, sessionId:row.capture_session_id ?? row.agent_event_id, calibration,
    frames:originals.map(frame => ({ frameId:frame.frameId, capturedAt:frame.capturedAt, mimeType:"image/jpeg",
      base64:Buffer.from(frame.jpeg).toString("base64") })) };
}

export async function publishHybrid(admin: SupabaseClient, digest: string, input: z.infer<typeof hybridPublishSchema>) {
  const {data:org,error:scopeError} = await admin.rpc("inference_hybrid_station_scope", {p_digest:digest});
  if (scopeError) throw Error("hybrid_station_scope");
  if (org !== input.view.organizationId) return null;
  const row = await ingestion(admin, input.ingestionId,org);
  const view = input.view;
  const from = Date.parse(view.context.firstAt), to = Date.parse(view.context.lastAt);
  const shared = view.evidenceMode==="shared_capture";
  const request = localRequestId(row.id);
  if (view.cameraId!==row.camera_id || view.eventId!==row.agent_event_id || to<from ||
      view.evidenceAnchors.some(anchor => {
        const index=anchor.requestId.startsWith(request+"-") ? anchor.requestId.slice(request.length+1) : "";
        return !/^\d{1,3}$/.test(index) || Number(index)>=(shared ? 128 : 4) ||
          !uuid.safeParse(anchor.frameId).success;
      }) ||
      view.context.facts.some(fact => Date.parse(fact.firstObservedAt)<from || Date.parse(fact.lastObservedAt)>to ||
        Date.parse(fact.firstObservedAt)>Date.parse(fact.lastObservedAt))) return null;
  if (view.temporal && (!temporalEnabled() || !shared || !row.capture_session_id || !view.selectedFrames ||
     !validTemporal(view.temporal,view.context.facts,request,from,to,!!view.context.coverage.gaps.length,view.selectedFrames))) return null;
  const manifest = shared ? [] : await bindings(admin,row);
  if (shared ? (
    from<Date.parse(row.started_at) || to>Date.parse(row.ended_at) ||
    view.selectedFrames===undefined ||
    (view.status==="observed" && (!row.capture_session_id || !view.evidenceAnchors.length || !view.selectedFrames)) ||
    (view.selectedFrames===0 && (view.evidenceAnchors.length>0 || view.context.facts.length>0 ||
      view.context.observedPeoplePeak!==null || view.context.observedVehiclesPeak!==null))
  ) : (
    !view.evidenceAnchors.length || from<Date.parse(manifest[0].captured_at) || to>Date.parse(manifest.at(-1)!.captured_at) ||
      view.evidenceAnchors.some(anchor => !manifest.some(frame => frame.storage_asset_id===anchor.frameId))
  )) return null;
  const {data,error} = await admin.rpc("inference_hybrid_publish", { p_digest:digest,p_ingestion:row.id,p_lease:input.lease,p_body:view });
  if (error) throw Error("hybrid_publish");
  return data ? { ack:data, row, manifest, view } : null;
}

export async function complementHybrid(admin: SupabaseClient, digest: string,
  publication: NonNullable<Awaited<ReturnType<typeof publishHybrid>>>) {
  const { row, manifest, view } = publication;
  if (view.evidenceMode==="shared_capture") {
    if ((publication.ack as {duplicate?:boolean})?.duplicate===true) return;
    if (isolatedInferencePreview() && process.env.MONITORIA_INFERENCE_SHARED_REFERENCE_LUNA==="1" && process.env.MONITORIA_INFERENCE_LUNA_ENABLED==="1" && !!process.env.OPENAI_API_KEY && row.organization_id===process.env.MONITORIA_INFERENCE_LUNA_ORGANIZATION_ID && view.status==="observed") {
      await reviewSharedReference(admin,digest,row,view,()=>bindings(admin,row));
    }
    return;
  }
  if (process.env.MONITORIA_INFERENCE_LUNA_ENABLED!=="1" || !view.fallbackReason ||
      row.organization_id!==process.env.MONITORIA_INFERENCE_LUNA_ORGANIZATION_ID) return;
  const allowed = async () => {
    const {data,error} = await admin.rpc("inference_hybrid_luna_authority", {
      p_digest:digest,p_ingestion:row.id,p_revision:view.eventRevision,
    });
    if (error) throw Error("hybrid_luna_authority");
    return typeof data==="string" ? data : null;
  };
  const installationId = await allowed();
  if (!installationId) return;
  const trusted = { ...trustedScope(row,installationId), publishedRevision:view.eventRevision,
    stillAuthorized:async () => await allowed() === installationId };
  await runAuthorizedInferenceLuna(admin, {
    schemaVersion:"monitoria-luna-review/1", organizationId:view.organizationId,cameraId:view.cameraId,
    eventId:view.eventId,eventRevision:view.eventRevision,reason:view.fallbackReason,context:view.context,
    evidenceAnchors:view.evidenceAnchors,idempotencyKey:inferenceLunaKey(trusted),
  },trusted,view.evidenceAnchors.flatMap(anchor => manifest.some(frame => frame.storage_asset_id===anchor.frameId)
    ? [{ ...anchor,storageAssetId:anchor.frameId }] : []));
  const {error} = await admin.rpc("inference_hybrid_reconcile",{p_ingestion:row.id});
  if (error) throw Error("hybrid_luna_reconcile");
}
