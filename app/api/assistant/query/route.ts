import { AssistantClarificationError, ConversationWindowSchema, resolveConversationWindow, type ConversationWindow } from "@/src/assistant/followup-v3";
import { boundedVipPilotWindow, vipPilotAnchorNow } from "@/src/assistant/vip-pilot-window";
import { assistantErrorMessage } from "@/src/assistant/client-errors";
import { AssistantScopedSearchUnavailableError, SCOPED_SEARCH_UNAVAILABLE, SCOPED_SEARCH_UNAVAILABLE_MESSAGE } from "@/src/assistant/search-compatibility-v3";
import { assistantQueryMetrics } from "@/src/assistant/telemetry-v3";
import { evidenceMatches } from "@/src/assistant/evidence-presentation-v3";
import { sanitizeAssistantScope, requestsAllCameras } from "@/src/assistant/scope-v3";
import { assistantMaySuggestMcp } from "@/src/assistant/mcp-guidance";
import { NextResponse } from "next/server";
import { z } from "zod";
import { addAssistantUsage, answerAssistantQuery, planAssistantQuery, suggestEmptySearchTerms } from "@/src/assistant/openai";
import { ZERO_ASSISTANT_USAGE } from "@/src/assistant/deterministic";
import { recoverEmptySearch, shouldRecoverEmptySearch } from "@/src/assistant/zero-result-recovery";
import { searchEvents } from "@/src/lib/event-search-data";
import { buildAssistantChart } from "@/src/assistant/chart";
import { ensureAfterClosingConclusion } from "@/src/assistant/deterministic-v2";
import { AssistantPlanV2Schema, type AssistantDirectoryV2, type AssistantHistoryItemV2, type AssistantPlanV2 } from "@/src/assistant/v2-contracts";
import { executeAssistantPlanV2 } from "@/src/assistant/executor-v2";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization, getOrganizationCameras, getOrganizationSites } from "@/src/lib/dashboard-data";
import { addDaysToDateOnly, dateOnlyToIso, siteTimezone } from "@/src/lib/event-search-data";
import { assistantPeriodLabel, localizeAssistantPayload } from "@/src/lib/assistant-display";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";
import { consumeRateLimit, rateLimitHeaders } from "@/src/lib/rate-limit";
import { estimateVisionCostBreakdown } from "@/src/vision/cost";
import {answerPdvIntegrationQuery,classifyPdvQuestion,type PdvQuestionKind} from "@/src/assistant/pdv-integration-query";
import {loadPdvSaleVisualEvidence,pdvSaleFrameHref} from "@/src/pdv-legal/sale-visual-evidence";
import {saleCustomerPresentation} from "@/src/pdv-legal/sale-customer-presentation";
import {pdvSaleDetailHref} from "@/src/pdv-legal/sale-adjacent-navigation";
import {fiscalSaleEventDisplay} from "@/src/pdv-legal/fiscal-event-display";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const RequestSchema = z.object({
  message: z.string().trim().min(2).max(2000),
  threadId: z.string().uuid().nullable(),
  scope: z.enum(["vip_pilot", "standard_trial"]).optional(),
  fromDate: DateOnlySchema,
  toDate: DateOnlySchema,
  cameraId: z.string().uuid().nullable(),
  siteId: z.string().uuid().nullable(),
  ageGroup: z
    .enum(["child", "adult"])
    .nullable()
    .optional()
    .default(null),
}).strict();

type EvidenceResponse = {
  id: string;
  startedAt: string;
  headline: string;
  summary: string;
  cameraName: string;
  cameraId: string;
  siteName: string;
  confidence: number;
  thumbnailAssetId: string | null;
};

function currentDateInZone(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function relationOne<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}
function isValidDateOnly(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
function safeDate(value: string | null, fallback: string) { return isValidDateOnly(value) ? value : fallback; }
function dateInZone(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}
async function earliestAvailableDate(input: {
  admin: ReturnType<typeof createAdminClient>;
  organizationId: string;
  cameraId: string | null;
  siteId: string | null;
  timeZone: string;
}) {
  let query = input.admin
    .from("events")
    .select("started_at")
    .eq("organization_id", input.organizationId)
    .is("deleted_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("started_at", { ascending: true })
    .limit(1);

  if (input.cameraId) query = query.eq("camera_id", input.cameraId);
  if (input.siteId) query = query.eq("site_id", input.siteId);

  const { data, error } = await query;
  const startedAt = data?.[0]?.started_at;
  if (error || !startedAt) return null;
  return dateInZone(String(startedAt), input.timeZone);
}
function previousPeriod(fromDate: string, toDate: string) {
  const from = new Date(`${fromDate}T00:00:00Z`);
  const to = new Date(`${toDate}T00:00:00Z`);
  const days = Math.max(1, Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1);
  const compareTo = addDaysToDateOnly(fromDate, -1);
  return { compareFrom: addDaysToDateOnly(compareTo, -(days - 1)), compareTo };
}

async function hydrateEvidence(organizationId: string, eventIds: string[], userClient: any): Promise<EvidenceResponse[]> {
  const ids = [...new Set(eventIds)].slice(0, 12);
  if (!ids.length) return [];
  const admin = userClient;
  const now = new Date().toISOString();
  const currentEvents = admin.from("events").select(`id,camera_id,started_at,headline,summary,confidence,camera:cameras(name),site:sites(name)`).eq("organization_id", organizationId).in("id", ids).is("deleted_at", null);
  const currentAssets = admin.from("storage_assets").select("id,event_id,captured_at").eq("organization_id", organizationId).in("event_id", ids).eq("status", "ready").is("deleted_at", null).order("captured_at", { ascending: false });
  const [{ data: events, error: eventError }, { data: assets, error: assetError }] = await Promise.all([
    currentEvents.gt("expires_at", now),
    currentAssets.or(`expires_at.is.null,expires_at.gt.${now}`),
  ]);
  if (eventError || assetError) throw new Error("assistant_evidence_unavailable");
  const assetByEvent = new Map<string, string>();
  for (const asset of assets ?? []) {
    const eventId = String((asset as any).event_id);
    if (!assetByEvent.has(eventId)) assetByEvent.set(eventId, String((asset as any).id));
  }
  const byId = new Map<string, EvidenceResponse>();
  for (const event of events ?? []) {
    const camera = relationOne((event as any).camera);
    const site = relationOne((event as any).site);
    const id = String((event as any).id);
    byId.set(id, {
      id,
      startedAt: String((event as any).started_at),
      headline: String((event as any).headline),
      summary: String((event as any).summary),
      cameraName: String((camera as any)?.name ?? "Câmera"),
      cameraId: String((event as any).camera_id),
      siteName: String((site as any)?.name ?? "Local"),
      confidence: Number((event as any).confidence ?? 0),
      thumbnailAssetId: assetByEvent.get(id) ?? null,
    });
  }
  return ids.flatMap((id) => byId.get(id) ? [byId.get(id)!] : []);
}

function stringArray(value: unknown) {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function directoryFromRpc(value: unknown, fallback: AssistantDirectoryV2): AssistantDirectoryV2 {
  const row = objectValue(value);
  const mapBase = (items: unknown) => Array.isArray(items) ? items.map(objectValue) : [];
  if (row.error) return fallback;
  return {
    sites: mapBase(row.sites).map((x) => ({ id: String(x.id), name: String(x.name), timezone: String(x.timezone) })),
    cameras: mapBase(row.cameras).map((x) => ({
      id: String(x.id), name: String(x.name), siteId: String(x.siteId),
      sourceKind: x.sourceKind === "local_recording" ? "local_recording" as const : "live_camera" as const,
    })),
    zones: mapBase(row.zones).map((x) => ({
      id: String(x.id), name: String(x.name), cameraId: String(x.cameraId), siteId: String(x.siteId),
      zoneType: String(x.zoneType ?? ""), description: String(x.description ?? ""), personRoleHint: x.personRoleHint ? String(x.personRoleHint) : null,
    })),
    visualEntities: mapBase(row.visualEntities).map((x) => ({
      id: String(x.id), name: String(x.name), cameraId: String(x.cameraId), siteId: String(x.siteId),
      entityType: String(x.entityType ?? ""), aliases: stringArray(x.aliases), enabled: x.enabled !== false, reliability: String(x.reliability ?? ""),
    })),
    processes: mapBase(row.processes).map((x) => ({
      id: String(x.id), name: String(x.name), processCode: String(x.processCode ?? ""),
      cameraId: x.cameraId ? String(x.cameraId) : null, siteId: String(x.siteId), description: String(x.description ?? ""),
      sessionType: String(x.sessionType ?? ""), aliases: stringArray(x.aliases),
    })),
  };
}

function applySelectedAgeGroup(
  plan: AssistantPlanV2,
  selectedAgeGroup: "child" | "adult" | null,
): AssistantPlanV2 {
  if (!selectedAgeGroup) return plan;

  let applied = false;
  const operations = plan.operations.map((op) => {
    if (op.kind !== "search_events") return op;
    applied = true;
    return {
      ...op,
      apparentAgeGroup: selectedAgeGroup,
      subject:
        selectedAgeGroup === "child"
          ? "Provável criança"
          : "Provável adulto",
    };
  });

  if (!applied && operations.length < 6) {
    operations.push({
      id: `op${operations.length + 1}`,
      kind: "search_events",
      aggregation: "list",
      metric: "events",
      subject:
        selectedAgeGroup === "child"
          ? "Provável criança"
          : "Provável adulto",
      cameraId: plan.legacyPlan.cameraId,
      siteId: plan.legacyPlan.siteId,
      fromCameraId: null,
      toCameraId: null,
      zoneId: null,
      visualEntityId: null,
      processId: null,
      eventTypes: [],
      apparentAgeGroup: selectedAgeGroup,
      afterConfirmedClosing: null,
    });
  }

  return AssistantPlanV2Schema.parse({
    ...plan,
    operations,
    plannerNotes: [
      ...plan.plannerNotes,
      `ui_age_group:${selectedAgeGroup}`,
    ].slice(0, 8),
  });
}


export async function POST(request: Request) {
  const started = performance.now();
  const requestNow = new Date();
  const executionSignal = AbortSignal.any([request.signal, AbortSignal.timeout(55000)]);
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ ok: false, error: "authentication_required" }, { status: 401 });
  let body: z.infer<typeof RequestSchema>;
  try { body = RequestSchema.parse(await request.json()); }
  catch { return NextResponse.json({ ok: false, error: "invalid_request" }, { status: 400 }); }

  const organization = await getCurrentOrganization(user.id);
  if (!organization) return NextResponse.json({ ok: false, error: "organization_not_found" }, { status: 404 });

  const [sites, cameras] = await Promise.all([getOrganizationSites(organization.id), getOrganizationCameras(organization.id)]);
  const allowedSiteIds = new Set(sites.map((x) => x.id));
  const allowedCameraIds = new Set(cameras.map((x) => x.id));
  let selectedSiteId = body.siteId && allowedSiteIds.has(body.siteId) ? body.siteId : null;
  const selectedCamera = body.cameraId && allowedCameraIds.has(body.cameraId) ? cameras.find((x) => x.id === body.cameraId) ?? null : null;
  if ((body.siteId && !allowedSiteIds.has(body.siteId)) || (body.cameraId && !selectedCamera) ||
    (selectedCamera && selectedSiteId && selectedCamera.siteId !== selectedSiteId)) {
    return NextResponse.json({ ok: false, error: "invalid_scope" }, { status: 400 });
  }
  let selectedCameraId = selectedCamera?.id ?? null;
  // An explicit "em qualquer câmera" request searches all authorized cameras;
  // a stale picker choice must not silently narrow it.
  if (requestsAllCameras(body.message)) {
    selectedSiteId = null;
    selectedCameraId = null;
  }
  const timeZone = siteTimezone(sites, selectedSiteId);
  const currentDate = currentDateInZone(timeZone);

  let rateLimit;
  try { rateLimit = await consumeRateLimit({ scope: "assistant-query", subject: `${organization.id}:${user.id}`, limit: 15, windowSeconds: 60 }); }
  catch { return NextResponse.json({ ok: false, error: "rate_limit_unavailable" }, { status: 503 }); }
  if (!rateLimit.allowed) return NextResponse.json({ ok: false, error: "too_many_requests" }, { status: 429, headers: rateLimitHeaders(rateLimit) });

  const admin = createAdminClient();
  const supabase = await createClient();
  // Resolve VIP capture on the server; never trust user-provided trial IDs/dates.
  let vipPilot: { id: string; from: string; to: string } | null = null;
  if (body.scope === "vip_pilot") {
    const { data: vipProject, error: projectError } = await admin.from("vip_projects")
      .select("id,status").eq("organization_id", organization.id)
      .in("status", ["trial_running", "trial_completed", "proposal", "payment_pending"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (projectError || !vipProject) {
      console.warn("assistant_vip_scope_unavailable", { category: projectError ? "project_query" : "project_missing" });
      return NextResponse.json({ ok: false, error: "vip_pilot_unavailable",
        message: "Não encontrei um piloto VIP disponível para esta organização." }, { status: 403 });
    }
    const { data: trial, error: trialError } = await admin.from("trial_runs")
      .select("id,capture_started_at,capture_ends_at,exploration_ends_at,status")
      .eq("organization_id", organization.id).eq("vip_project_id", vipProject.id)
      // trial_runs.status is the PostgreSQL enum trial_run_status. "capture" is NOT a valid member;
      // using it rejects the entire PostgREST request (SQLSTATE 22P02), including valid exploration trials.
      .eq("trial_mode", "sales_assisted").in("status", ["running", "capture_completed", "exploration"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (trialError || !trial || !trial.capture_started_at || !trial.capture_ends_at ||
      !trial.exploration_ends_at || Date.parse(trial.exploration_ends_at) <= requestNow.getTime()) {
      console.warn("assistant_vip_scope_unavailable", { category: trialError ? "trial_query" : !trial ? "trial_missing" : "window_unavailable" });
      return NextResponse.json({ ok: false, error: "vip_pilot_unavailable",
        message: "O período de exploração do piloto não está mais disponível." }, { status: 403 });
    }
    vipPilot = { id: String(trial.id), from: String(trial.capture_started_at), to: String(trial.capture_ends_at) };
  }
  if (body.scope === "standard_trial") {
    const { data: trial, error: trialError } = await admin.from("trial_runs")
      .select("id,capture_started_at,capture_ends_at,exploration_ends_at,status")
      .eq("organization_id", organization.id)
      .is("vip_project_id", null)
      .in("status", ["running", "capture_completed", "exploration"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (trialError || !trial || !trial.capture_started_at || !trial.capture_ends_at ||
      !trial.exploration_ends_at || Date.parse(trial.exploration_ends_at) <= requestNow.getTime()) {
      return NextResponse.json({ ok: false, error: "standard_trial_unavailable",
        message: "O período de exploração do seu teste não está mais disponível." }, { status: 403 });
    }
    vipPilot = { id: String(trial.id), from: String(trial.capture_started_at), to: String(trial.capture_ends_at) };
  }
  const fallbackDirectory: AssistantDirectoryV2 = {
    sites: sites.map((x) => ({ id: x.id, name: x.name, timezone: x.timezone })),
    cameras: cameras.map((x) => ({ id: x.id, name: x.name, siteId: x.siteId, sourceKind: x.sourceKind })),
    zones: [], visualEntities: [], processes: [],
  };
  const directoryRpc = await supabase.rpc("assistant_context_directory_v2", { p_organization_id: organization.id });
  if (directoryRpc.error || objectValue(directoryRpc.data).error || !Array.isArray(objectValue(directoryRpc.data).zones)) {
    console.warn("assistant_context_directory_unavailable", { category: directoryRpc.error ? "rpc_error" : "invalid_result" });
    return NextResponse.json({ ok: false, error: "search_temporarily_unavailable" }, { status: 503 });
  }
  const directory = directoryFromRpc(directoryRpc.data, fallbackDirectory);

  const isNewThread = !body.threadId;
  let threadId = body.threadId;
  let history: AssistantHistoryItemV2[] = [];
  let previousPdvKind:PdvQuestionKind|null=null;
  if (threadId) {
    const { data: thread } = await admin.from("assistant_threads").select("id").eq("id", threadId).eq("organization_id", organization.id).eq("created_by", user.id).is("archived_at", null).maybeSingle();
    if (!thread) return NextResponse.json({ ok: false, error: "thread_not_found" }, { status: 404 });
    const { data: rows, error: historyError } = await admin.from("assistant_messages").select("role,content,query_plan").eq("organization_id", organization.id).eq("thread_id", threadId).order("created_at", { ascending: false }).limit(12);
    if (historyError) return NextResponse.json({ ok: false, error: "assistant_context_unavailable", message: assistantErrorMessage("assistant_context_unavailable") }, { status: 503 });
    const lastFiscal=(rows??[]).find((row:any)=>row.role==="assistant");
    const previous=objectValue(objectValue(lastFiscal?.query_plan).pdvIntegration).kind;
    previousPdvKind=previous==="cancelled"||previous==="differences"||previous==="reviews"||previous==="estimate_reviews"||previous==="sales"||
      previous==="units"||previous==="revenue"||previous==="products"||previous==="operations"||previous==="comparison"||previous==="quality"?previous:null;
    history = (rows ?? []).reverse().map((row: any) => ({
      role: row.role === "assistant" ? "assistant" : "user",
      content: String(row.content).slice(0, 1800),
      window: (() => { const parsed = ConversationWindowSchema.safeParse(objectValue(row.query_plan).executionWindow); return parsed.success ? parsed.data : null; })(),
      windowExact: objectValue(row.query_plan).executionWindowIsExact === true,
      cameraIds: stringArray(objectValue(row.query_plan).conversationCameraIds).filter(id => allowedCameraIds.has(id)).slice(0, 12),
      plan: (() => {
        const raw = objectValue(row.query_plan);
        const operations = Array.isArray(raw.operations)
          ? raw.operations.map((operation) => {
              const item = objectValue(operation);
              return {
                ...item,
                apparentAgeGroup:
                  item.apparentAgeGroup === "child" ||
                  item.apparentAgeGroup === "adult"
                    ? item.apparentAgeGroup
                    : null,
              };
            })
          : raw.operations;
        const parsed = AssistantPlanV2Schema.safeParse({
          version: raw.version,
          legacyPlan: raw.legacyPlan,
          operations,
          plannerNotes: raw.plannerNotes ?? [],
        });
        return parsed.success ? parsed.data : null;
      })(),
    }));
  }
  // Fiscal questions must never be routed to the events-only planner. Use
  // the SAME authenticated organization, camera scope, message quota and
  // durable thread contract, but read sales through the existing PDV gates.
  let fiscalKind=body.scope?null:classifyPdvQuestion(body.message,previousPdvKind);
  // A generic "inconsistência" can mean an operational camera anomaly.
  // Only assume fiscal intent without a fiscal noun when this organization
  // has a PDV integration configured. An explicit fiscal question still
  // receives an honest "integration unavailable" instead of camera counts.
  const explicitFiscal=/\b(pdv|fiscal|vendas?|caixas?|cupons?|itens?|produtos?)\b/i.test(
    body.message.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase());
  if(fiscalKind==="differences"&&!explicitFiscal&&previousPdvKind!=="differences"){
    if(process.env.PDV_LEGAL_MONITORING_ENABLED!=="true")fiscalKind=null;
    else{
      const {data:connection,error}=await admin.from("pdv_legal_connections")
        .select("organization_id").eq("organization_id",organization.id).maybeSingle();
      // Fail closed on lookup errors; do not send actual fiscal questions to
      // the event-count planner just because a PDV query failed transiently.
      if(!error&&!connection)fiscalKind=null;
    }
  }
  if(fiscalKind){
    const balance=await supabase.rpc("get_assistant_balance",{p_organization_id:organization.id});
    if(balance.error)return NextResponse.json({ok:false,error:"assistant_context_unavailable"},{status:503});
    if(objectValue(balance.data).accessAllowed!==true)
      return NextResponse.json({ok:false,error:"assistant_allowance_exhausted",
        message:assistantErrorMessage("assistant_allowance_exhausted")},{status:402});
    const fiscalCameraIds=selectedCameraId?[selectedCameraId]:
      selectedSiteId?cameras.filter(camera=>camera.siteId===selectedSiteId).map(camera=>camera.id):
      (fiscalKind==="operations"||fiscalKind==="products"||fiscalKind==="revenue"||fiscalKind==="units")&&cameras.length>0&&cameras.length<=32?cameras.map(camera=>camera.id):undefined;
    if(fiscalCameraIds&&fiscalCameraIds.length===0)
      return NextResponse.json({ok:false,error:"invalid_scope"},{status:400});
    if(!threadId){
      const {data:created,error}=await admin.from("assistant_threads").insert({
        organization_id:organization.id,created_by:user.id,title:body.message.replace(/\s+/g," ").slice(0,80),
      }).select("id").single();
      if(error||!created)return NextResponse.json({ok:false,error:"thread_creation_failed"},{status:500});
      threadId=String(created.id);
    }
    const fiscalThreadId=threadId!;
    const {data:question,error:questionError}=await admin.from("assistant_messages").insert({
      organization_id:organization.id,thread_id:fiscalThreadId,role:"user",
      content:body.message,created_by:user.id,
    }).select("id,created_at").single();
    if(questionError||!question){
      if(isNewThread)await admin.from("assistant_threads").delete().eq("id",fiscalThreadId)
        .eq("organization_id",organization.id).eq("created_by",user.id);
      return NextResponse.json({ok:false,error:"message_creation_failed"},{status:503});
    }
    try{
      const fiscal=await answerPdvIntegrationQuery({
        organizationId:organization.id,kind:fiscalKind,message:body.message,
        today:currentDate,timeZone,fromDate:body.fromDate,toDate:body.toDate,
        selectedCameraIds:fiscalCameraIds,reportScope:{site:selectedSiteId??undefined,camera:selectedCameraId??undefined},
      });
      executionSignal.throwIfAborted();
      // Reuse the authorized fiscal details and media endpoints. Never put
      // receipt identifiers in camera-event evidence IDs or invent thumbnails.
      const fiscalSales=fiscal.sales.slice(0,12);
      let visualBySale:Awaited<ReturnType<typeof loadPdvSaleVisualEvidence>>=new Map();
      if(fiscalSales.length){
        try{
          visualBySale=await loadPdvSaleVisualEvidence({organizationId:organization.id,sales:fiscalSales});
        }catch{
          // Evidence is optional: fiscal results and receipt links remain usable.
          console.warn("assistant_pdv_optional_visual_evidence_unavailable");
        }
      }
      const pdvSales=fiscalSales.map(sale=>{
        const visual=visualBySale.get(sale.key);
        const display=fiscalSaleEventDisplay(sale);
        const presentation=saleCustomerPresentation(sale,visual);
        const title=fiscal.kind==="differences"||fiscal.kind==="reviews"||fiscal.kind==="estimate_reviews"?presentation.title:
          fiscal.kind==="cancelled"&&sale.hasItemCancellation?"Venda com item cancelado":display.headline;
        const description=fiscal.kind==="differences"||fiscal.kind==="reviews"||fiscal.kind==="estimate_reviews"
          ?presentation.summary
          :visual?.supplementary?.summary??display.summary;
        return {
          key:sale.key,href:pdvSaleDetailHref(sale),receivedAt:sale.receivedAt,
          cameraName:sale.cameraName,zoneName:sale.zoneName??"Caixa "+sale.terminalId.slice(-4),
          headline:title,summary:description.slice(0,360),
          thumbnailUrl:visual?.image?pdvSaleFrameHref(visual.image):null,
          hasVideo:Boolean(visual?.videos.length),
        };
      });
      const caution=fiscal.caution;
      const storedPlan={pdvSales,pdvIntegration:{kind:fiscal.kind,complete:fiscal.complete,
        fromDate:fiscal.fromDate,toDate:fiscal.toDate},
        periodLabel:fiscal.periodLabel,caution,suggestions:fiscal.suggestions};
      const {data:reply,error:replyError}=await admin.from("assistant_messages").insert({
        organization_id:organization.id,thread_id:fiscalThreadId,role:"assistant",
        content:fiscal.answer,evidence_event_ids:[],query_plan:storedPlan,
        model:"deterministic-pdv",usage:ZERO_ASSISTANT_USAGE,
        estimated_cost_usd:0,created_by:null,
      }).select("id,created_at").single();
      if(replyError||!reply)throw new Error("assistant_message_failed");
      await admin.from("assistant_threads").update({
        last_message_at:reply.created_at,updated_at:reply.created_at,
      }).eq("id",fiscalThreadId).eq("organization_id",organization.id).eq("created_by",user.id);
      return NextResponse.json({ok:true,threadId:fiscalThreadId,
        userMessage:{id:String(question.id),role:"user",content:body.message,
          createdAt:String(question.created_at),evidenceEventIds:[],
          periodLabel:null,caution:null,suggestions:[],chart:null},
        assistantMessage:{id:String(reply.id),role:"assistant",content:fiscal.answer,
          createdAt:String(reply.created_at),evidenceEventIds:[],
          periodLabel:fiscal.periodLabel,caution,suggestions:fiscal.suggestions,chart:null,pdvSales},
        evidence:[]},{headers:{"Cache-Control":"no-store"}});
    }catch(error){
      const cleanup=await admin.from("assistant_messages").delete().eq("id",question.id)
        .eq("organization_id",organization.id).eq("thread_id",fiscalThreadId)
        .eq("created_by",user.id);
      if(cleanup.error)console.error("assistant_pdv_credit_release_unavailable");
      if(isNewThread)await admin.from("assistant_threads").delete().eq("id",fiscalThreadId)
        .eq("organization_id",organization.id).eq("created_by",user.id);
      console.warn("assistant_pdv_query_unavailable",{category:error instanceof Error?error.message:"unknown"});
      return NextResponse.json({ok:false,error:"assistant_query_failed",
        message:"Não consegui consultar o PDV Legal agora. Tente novamente."},{status:503});
    }
  }
  let planned: Awaited<ReturnType<typeof planAssistantQuery>>;
  let plan: AssistantPlanV2;
  let preciseWindow: ConversationWindow | null;
  try {
    const planningMessage = vipPilot && /^(?:pesquise|procure|busque)(?: tudo)? nos? [úu]ltimos? \\d{1,3} minutos?[?.!]?$/i.test(body.message.trim())
      ? body.message.replace(/^(?:pesquise|procure|busque)(?: tudo)?/i, "Resuma o que aconteceu") : body.message;
    planned = await planAssistantQuery({
      signal: executionSignal,
      authorizeProvider: async () => {
        const query = supabase.rpc("get_assistant_balance", { p_organization_id: organization.id });
        const balance = await (typeof query.abortSignal === "function" ? query.abortSignal(executionSignal) : query);
        if (balance.error) throw new Error("assistant_context_unavailable");
        if (objectValue(balance.data).accessAllowed !== true) throw new Error(String(objectValue(balance.data).blockReason ?? "assistant_access_not_entitled"));
      },
      organizationId: organization.id, message: planningMessage, currentDate, timezone: timeZone,
      selectedFrom: body.fromDate, selectedTo: body.toDate, selectedCameraId, selectedSiteId, directory, history,
    });
    const sanitizedPlan = sanitizeAssistantScope(
      planned.plan,
      directory,
      selectedCameraId,
      selectedSiteId,
    );
    plan = applySelectedAgeGroup(
      sanitizedPlan,
      body.ageGroup,
    );
    preciseWindow = resolveConversationWindow({
      message: body.message, plan, history,
      now: vipPilot ? vipPilotAnchorNow(vipPilot.to, requestNow) : requestNow,
      selectedPeriod: Boolean(body.fromDate || body.toDate),
    });
    if (vipPilot) {
      try {
        // By default, query the full 60-minute capture, not "now".
        const requested = preciseWindow ?? (body.fromDate || body.toDate ? {
          fromIso: dateOnlyToIso(body.fromDate ?? plan.legacyPlan.fromDate ?? currentDate, timeZone)!,
          toIso: dateOnlyToIso(addDaysToDateOnly(body.toDate ?? plan.legacyPlan.toDate ?? currentDate, 1), timeZone)!,
        } : null);
        const bounded = boundedVipPilotWindow({
          captureStartedAt: vipPilot.from, captureEndsAt: vipPilot.to, now: requestNow, requested,
        });
        preciseWindow = { fromIso: bounded.fromIso, toIso: bounded.toIso };
      } catch {
        throw new AssistantClarificationError("Esse período está fora da captura do piloto. Pergunte sobre os acontecimentos gravados durante a demonstração.");
      }
    }
    if (preciseWindow) {
      const zone = siteTimezone(sites, plan.legacyPlan.siteId);
      if ((body.fromDate && !isValidDateOnly(body.fromDate)) || (body.toDate && !isValidDateOnly(body.toDate))) throw new Error("assistant_scope_invalid");
      const lower = body.fromDate ? Date.parse(dateOnlyToIso(body.fromDate, zone)!) : -Infinity;
      const upper = body.toDate ? Date.parse(dateOnlyToIso(addDaysToDateOnly(body.toDate, 1), zone)!) : Infinity;
      const from = Math.max(Date.parse(preciseWindow.fromIso), lower);
      const to = Math.min(Date.parse(preciseWindow.toIso), upper);
      if (from >= to) throw new AssistantClarificationError("O período selecionado não inclui o intervalo da conversa. Confira os filtros antes de continuar.");
      preciseWindow = { fromIso: new Date(from).toISOString(), toIso: new Date(to).toISOString() };
    }
    executionSignal.throwIfAborted();
  } catch (error) {
    const clarification = error instanceof AssistantClarificationError;
    const code = clarification ? "assistant_clarification_required" : error instanceof Error && ["assistant_scope_invalid", "assistant_allowance_exhausted", "assistant_access_not_entitled"].includes(error.message) ? error.message : "assistant_context_unavailable";
    if (body.scope === "vip_pilot") console.warn("assistant_vip_plan_unavailable", { category: code });
    return NextResponse.json({ ok: false, error: code, message: clarification ? error.userMessage : assistantErrorMessage(code) }, { status: clarification ? 422 : code === "assistant_context_unavailable" ? 503 : 400, headers: { "Cache-Control": "no-store" } });
  }
  if (!threadId) {
    const { data: created, error } = await admin.from("assistant_threads").insert({ organization_id: organization.id, created_by: user.id, title: body.message.replace(/\s+/g, " ").slice(0, 80) }).select("id").single();
    if (error || !created) return NextResponse.json({ ok: false, error: "thread_creation_failed" }, { status: 500 });
    threadId = String(created.id);
  }
  if (!threadId) return NextResponse.json({ ok: false, error: "thread_creation_failed" }, { status: 500 });
  const activeThreadId = threadId;

  const { data: userMessage, error: userMessageError } = await admin.from("assistant_messages").insert({
    organization_id: organization.id, thread_id: activeThreadId, role: "user", content: body.message, created_by: user.id,
  }).select("id,created_at").single();
  if (userMessageError || !userMessage) {
    if (isNewThread) await admin.from("assistant_threads").delete().eq("id", activeThreadId).eq("organization_id", organization.id).eq("created_by", user.id);
    const code = String(userMessageError?.message ?? "").includes("assistant_allowance_exhausted") ? "assistant_allowance_exhausted" : "message_creation_failed";
    return NextResponse.json({ ok: false, error: code, message: assistantErrorMessage(code) }, { status: code === "assistant_allowance_exhausted" ? 402 : 503 });
  }

  try {
    const effectiveTimeZone = siteTimezone(sites, plan.legacyPlan.siteId);
    let fromDate = safeDate(body.fromDate ?? plan.legacyPlan.fromDate, currentDate);
    let toDate = safeDate(body.toDate ?? plan.legacyPlan.toDate, currentDate);

    if (
      !body.fromDate &&
      plan.plannerNotes.includes("period:available")
    ) {
      const earliest = await earliestAvailableDate({
        admin,
        organizationId: organization.id,
        cameraId: plan.legacyPlan.cameraId,
        siteId: plan.legacyPlan.siteId,
        timeZone: effectiveTimeZone,
      });
      if (earliest) fromDate = earliest;
    }

    const fromIso = preciseWindow?.fromIso ?? dateOnlyToIso(fromDate, effectiveTimeZone)!;
    const toIso = preciseWindow?.toIso ?? dateOnlyToIso(addDaysToDateOnly(toDate, 1), effectiveTimeZone)!;
    if (preciseWindow) { fromDate = dateInZone(fromIso, effectiveTimeZone); toDate = dateInZone(toIso, effectiveTimeZone); }

    const fallbackComparison = previousPeriod(fromDate, toDate);
    const compareFromDate = safeDate(plan.legacyPlan.compareFromDate, fallbackComparison.compareFrom);
    const compareToDate = safeDate(plan.legacyPlan.compareToDate, fallbackComparison.compareTo);
    const needsComparison = plan.operations.some((op) => op.kind === "compare_periods");
    const compareFromIso = needsComparison ? dateOnlyToIso(compareFromDate, effectiveTimeZone)! : null;
    const compareToIso = needsComparison ? dateOnlyToIso(addDaysToDateOnly(compareToDate, 1), effectiveTimeZone)! : null;

    let executed = await executeAssistantPlanV2({ supabase, organizationId: organization.id, plan, fromIso, toIso, compareFromIso, compareToIso, signal: executionSignal, timeZone: effectiveTimeZone, selectedPeriod: Boolean(preciseWindow || body.fromDate || body.toDate) });
    let recoveryUsage = ZERO_ASSISTANT_USAGE;
    let recoveryKind: "not_needed" | "none" | "textual" | "lexical" | "unavailable" = "not_needed";
    if (!plan.plannerNotes.some(note => note.startsWith("conversation:")) && shouldRecoverEmptySearch(plan, executed)) {
      if (!process.env.OPENAI_API_KEY?.trim()) {
        recoveryKind = "unavailable";
      } else {
        try {
          const suggestion = await suggestEmptySearchTerms({
            signal: executionSignal,
            organizationId: organization.id, message: body.message, plan, history,
          });
          recoveryUsage = suggestion.usage;
          const recovery = await recoverEmptySearch({
            plan, execution: executed, terms: suggestion.terms, from: fromIso, to: toIso,
            search: (scope) => searchEvents(organization.id, {
              query: scope.query, from: scope.from, to: scope.to,
              cameraId: scope.cameraId, siteId: scope.siteId, limit: scope.limit, offset: 0,
              throwOnError: true,
            }),
          });
          executed = recovery.execution;
          recoveryKind = recovery.kind;
        } catch (error) {
          recoveryKind = "unavailable";
          console.warn("Pesquisa IA: recuperação textual indisponível", error instanceof Error ? error.name : "unknown");
        }
      }
    }
    // Evidence for a trial is confined to trial_run_id, not just a date range.
    if (vipPilot && executed.candidateEvidenceIds.length) {
      const { data: trialEvents, error: scopeError } = await admin.from("events")
        .select("id").eq("organization_id", organization.id).eq("trial_run_id", vipPilot.id)
        .in("id", executed.candidateEvidenceIds);
      if (scopeError) throw new Error("vip_pilot_evidence_unavailable");
      const inPilot = new Set((trialEvents ?? []).map(row => String(row.id)));
      executed = { ...executed, candidateEvidenceIds: executed.candidateEvidenceIds.filter(id => inPilot.has(id)) };
    }
    const authorizedEvidence = await hydrateEvidence(organization.id, executed.candidateEvidenceIds, supabase);
    if (authorizedEvidence) {
      const allowed = new Set(authorizedEvidence.map((event) => event.id));
      const original = objectValue(executed.retrievedData);
      const operations = objectValue(original.operationResults);
      executed = { ...executed,
        candidateEvidenceIds: executed.candidateEvidenceIds.filter((id) => allowed.has(id)),
        retrievedData: { ...original, operationResults: Object.fromEntries(Object.entries(operations).map(([id, value]) => {
          const payload = objectValue(value);
          if (!Array.isArray(payload.events)) return [id, value];
          const events = payload.events.filter((event) => allowed.has(String(objectValue(event).id)));
          return [id, { ...payload, events, returnedCount: events.length }];
        })) },
      };
    }
    executionSignal.throwIfAborted();
    const matches = evidenceMatches(executed.retrievedData, plan.operations);
    const localizedData = localizeAssistantPayload(executed.retrievedData, effectiveTimeZone);
    let verifiedPilotEventCount: number | null = null;
    if (vipPilot) {
      const { count, error: countError } = await admin.from("events")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organization.id).eq("trial_run_id", vipPilot.id)
        .gte("started_at", fromIso).lt("started_at", toIso)
        .is("deleted_at", null).gt("expires_at", requestNow.toISOString());
      if (countError || count === null) throw new Error("vip_pilot_count_unavailable");
      verifiedPilotEventCount = count;
    }
    // Enrich conversational answers with representative, RLS-authorized
    // trial events. A lexical zero must not hide the actual pilot activity.
    let pilotExamples: Array<{ time: string; camera: string; headline: string; summary: string }> = [];
    if (vipPilot && verifiedPilotEventCount && verifiedPilotEventCount > 0) {
      const { data: sample, error: sampleError } = await supabase.from("events")
        .select("camera_id,started_at,headline,summary")
        .eq("organization_id", organization.id).eq("trial_run_id", vipPilot.id)
        .gte("started_at", fromIso).lt("started_at", toIso)
        .is("deleted_at", null).gt("expires_at", requestNow.toISOString())
        .order("started_at", { ascending: false }).limit(48);
      if (sampleError) {
        // Optional narrative context must never break an otherwise authorized
        // query. Skip it rather than weakening the user's RLS.
        console.warn("assistant_vip_examples_unavailable", { category: "restricted_or_unavailable" });
      }
      const valid = sampleError ? [] : (sample ?? []).filter(event => allowedCameraIds.has(String(event.camera_id)));
      const stride = Math.max(1, Math.floor(valid.length / 10));
      const selected = valid.filter((_, index) => index % stride === 0).slice(0, 10);
      pilotExamples = selected.map(event => ({
        time: String(event.started_at), camera: cameras.find(camera => camera.id === event.camera_id)?.name ?? "Câmera",
        headline: String(event.headline ?? "").slice(0, 180),
        summary: String(event.summary ?? "").slice(0, 280),
      }));
    }
    const answered = await answerAssistantQuery({
      organizationId: organization.id, message: body.message, plan,
      retrievedData: localizedData, allowedEvidenceIds: executed.candidateEvidenceIds, history, evidence: authorizedEvidence,
      conversational: Boolean(vipPilot),
      pilotWindow: vipPilot ? { fromIso, toIso } : null,
      verifiedPilotEventCount,
      pilotExamples,
      authorizeProvider: async () => {
        const balance = await supabase.rpc("get_assistant_balance", { p_organization_id: organization.id });
        if (balance.error || objectValue(balance.data).accessAllowed !== true) throw new Error("assistant_access_not_entitled");
      },
      signal: executionSignal,
    });

    answered.answer.answer = ensureAfterClosingConclusion({
      answer: answered.answer.answer, plan, retrievedData: localizedData,
    });
    const mcpRecommended = assistantMaySuggestMcp(body.message);
    let evidenceIds = answered.answer.evidenceEventIds.filter((id) => executed.candidateEvidenceIds.includes(id));
    if (!evidenceIds.length) evidenceIds = executed.candidateEvidenceIds.slice(0, 4);
    const clock = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: effectiveTimeZone });
    const displayPeriodLabel = preciseWindow ? `${clock.format(new Date(fromIso))} a ${clock.format(new Date(toIso))}` : assistantPeriodLabel(fromDate, toDate, effectiveTimeZone);
    const localizedObject = objectValue(localizedData);
    const operationResults = objectValue(localizedObject.operationResults);
    const summaryOperation = plan.operations.find((op) => op.kind === "period_summary");
    const compareOperation = plan.operations.find((op) => op.kind === "compare_periods");
    let chartData: unknown = localizedData;
    if (compareOperation) {
      const comparison = objectValue(operationResults[compareOperation.id]);
      chartData = {
        periodA: { fromDate, toDate, summary: objectValue(comparison.periodA).summary },
        periodB: { fromDate: compareFromDate, toDate: compareToDate, summary: objectValue(comparison.periodB).summary },
      };
    } else if (summaryOperation) {
      chartData = { summary: objectValue(operationResults[summaryOperation.id]).summary };
    }
    const chartPlan = summaryOperation && !compareOperation && plan.legacyPlan.wantsChart
      ? { ...plan.legacyPlan, intent: "period_summary" as const }
      : plan.legacyPlan;
    let chart = buildAssistantChart({ plan: chartPlan, retrievedData: chartData, fromDate, toDate });
    if (chart && plan.plannerNotes.includes("chart:general_activity")) {
      chart = { ...chart, note: [chart.note, "Este gráfico mostra o movimento geral do período, não somente o movimento após o fechamento."].filter(Boolean).join(" ") };
    }
    if (plan.legacyPlan.wantsChart && !chart) {
      answered.answer.answer = [answered.answer.answer,
        "Não foi possível gerar o gráfico solicitado: faltam registros consolidados por horário nesse período."].join("\n\n");
    }
    const combinedUsage = addAssistantUsage(addAssistantUsage(planned.usage, answered.usage), recoveryUsage);
    const cost = estimateVisionCostBreakdown(answered.model, combinedUsage);
    const hybridMetrics = objectValue(executed.retrievedData).hybridTelemetry;
    const embeddingCostUsd = Array.isArray(hybridMetrics) ? hybridMetrics.reduce((sum, metric) =>
      sum + Number(objectValue(metric).embeddingCostUsd ?? 0), 0) : 0;
    const totalCostUsd = cost.totalCostUsd + embeddingCostUsd;
    const aggregateMetrics = assistantQueryMetrics({ elapsedMs: performance.now() - started,
      categories: plan.operations.map(op => op.kind), coverage: objectValue(executed.coverage).dataState,
      hybrid: hybridMetrics, costUsd: totalCostUsd });
    console.info("assistant_search_v3", aggregateMetrics);
    const storedPlan = {
      ...plan,
      legacyPlan: { ...plan.legacyPlan, fromDate, toDate },
      operations: plan.operations.map(op => ({ ...op, fromDate: op.fromDate ?? fromDate, toDate: op.toDate ?? toDate })),
      executionWindow: { fromIso, toIso },
      executionWindowIsExact: Boolean(preciseWindow),
      conversationCameraIds: [...new Set(authorizedEvidence.map(event => event.cameraId))].filter(id => allowedCameraIds.has(id)).slice(0, 12),
      periodLabel: displayPeriodLabel,
      caution: answered.answer.caution,
      suggestions: answered.answer.suggestions,
      mcpRecommended,
      chart,
      plannerSource: planned.source,
      localConfidence: planned.localConfidence,
      plannerResponseId: planned.responseId,
      answerResponseId: answered.responseId,
      dataState: objectValue(executed.coverage).dataState ?? null,
      recoveryKind,
      evidenceMatches: Object.fromEntries(evidenceIds.filter(id => matches[id]).map(id => [id, matches[id]])),
    };

    executionSignal.throwIfAborted();
    const { data: assistantMessage, error: assistantError } = await admin.from("assistant_messages").insert({
      organization_id: organization.id, thread_id: activeThreadId, role: "assistant", content: answered.answer.answer,
      evidence_event_ids: evidenceIds, query_plan: storedPlan, model: answered.model, usage: combinedUsage,
      estimated_cost_usd: totalCostUsd, created_by: null,
    }).select("id,created_at").single();
    if (assistantError || !assistantMessage) throw new Error(assistantError?.message ?? "assistant_message_failed");

    await Promise.allSettled([
      admin.from("assistant_threads").update({ last_message_at: assistantMessage.created_at, updated_at: assistantMessage.created_at }).eq("id", activeThreadId).eq("organization_id", organization.id).eq("created_by", user.id),
      admin.from("usage_events").insert({
        organization_id: organization.id, camera_id: plan.legacyPlan.cameraId, analysis_job_id: null,
        provider: "openai",
        model: answered.model, input_tokens: combinedUsage.inputTokens, cached_input_tokens: combinedUsage.cachedInputTokens,
        output_tokens: combinedUsage.outputTokens, reasoning_tokens: combinedUsage.reasoningTokens,
        estimated_cost_usd: totalCostUsd, pricing: cost.rates,
        metadata: {
          purpose: "assistant_query_v2", thread_id: activeThreadId, user_message_id: userMessage.id,
          assistant_message_id: assistantMessage.id, operations: plan.operations.map((op) => op.kind),
          planner_source: planned.source, data_state: objectValue(executed.coverage).dataState ?? null,
          recovery_kind: recoveryKind, cost_breakdown: cost,
          hybrid_search_v3: hybridMetrics ?? null, embedding_cost_usd: embeddingCostUsd, assistant_search_v3: aggregateMetrics,
        },
      }),
    ]);

    const evidence = authorizedEvidence.filter((item) => evidenceIds.includes(item.id));
    return NextResponse.json({
      ok: true,
      threadId: activeThreadId,
      userMessage: { id: String(userMessage.id), role: "user", content: body.message, createdAt: String(userMessage.created_at), evidenceEventIds: [], periodLabel: null, caution: null, suggestions: [], chart: null },
      assistantMessage: { id: String(assistantMessage.id), role: "assistant", content: answered.answer.answer, createdAt: String(assistantMessage.created_at), evidenceEventIds: evidenceIds, periodLabel: displayPeriodLabel, caution: answered.answer.caution, suggestions: answered.answer.suggestions, mcpRecommended, chart, evidenceMatches: storedPlan.evidenceMatches },
      evidence,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const scopedUnavailable = error instanceof AssistantScopedSearchUnavailableError;
    const diagnosticCode = error instanceof Error && [
      "vip_pilot_count_unavailable", "vip_pilot_evidence_unavailable",
      "assistant_access_not_entitled", "assistant_execution_unavailable",
      "assistant_evidence_unavailable", "assistant_message_failed",
    ].includes(error.message) ? error.message : "unclassified";
    console.error("assistant_query_failed", {
      category: error instanceof Error && error.message === "assistant_scope_invalid" ? "scope" : scopedUnavailable ? "capability" : "unavailable",
      component: body.scope === "vip_pilot" ? "vip_pilot" : "standard",
      diagnosticCode,
    });
    const release = () => admin.from("assistant_messages").delete().eq("id", userMessage.id).eq("organization_id", organization.id).eq("thread_id", activeThreadId).eq("created_by", user.id);
    let cleanup = await release();
    if (cleanup.error) cleanup = await release(); // Idempotent, bounded retry; trigger releases only this reservation.
    if (cleanup.error) console.error("assistant_query_cleanup_failed", { category: "reservation_release" });
    if (isNewThread) await admin.from("assistant_threads").delete().eq("id", activeThreadId).eq("organization_id", organization.id).eq("created_by", user.id);
    if (scopedUnavailable) return NextResponse.json({
      ok: false, error: SCOPED_SEARCH_UNAVAILABLE, message: SCOPED_SEARCH_UNAVAILABLE_MESSAGE,
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
    const scopeInvalid = error instanceof Error && error.message === "assistant_scope_invalid";
    return NextResponse.json({ ok: false, error: scopeInvalid ? "assistant_scope_invalid" : "assistant_query_failed", message: assistantErrorMessage(scopeInvalid ? "assistant_scope_invalid" : "assistant_query_failed") }, { status: scopeInvalid ? 400 : 503 });
  }
}
