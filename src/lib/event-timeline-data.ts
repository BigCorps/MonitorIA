import { createClient } from "@/src/lib/supabase/server";
import type { SearchEventRow } from "@/src/lib/event-search-data";

export type TimelineSearchRow = SearchEventRow & {
  rowKind: "event" | "analysis";
  analysisJobId: string;
  processingStatus: string;
  processingError: string | null;
};

export type TimelineSearchInput = {
  from?: string | null;
  to?: string | null;
  cameraIds?: string[];
  siteId?: string | null;
  eventType?: string | null;
  reviewFilter?: string | null;
  apparentAgeGroup?: "child" | "adult" | null;
  limit?: number;
  offset?: number;
  /** Rank probes should never fetch thumbnails for records not displayed. */
  skipThumbnails?: boolean;
};

export type TimelineSearchResult = {
  rows: TimelineSearchRow[];
  total: number;
};

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function nullableString(value: unknown) {
  return value === null || value === undefined || value === "" ? null : String(value);
}

function mapRow(row: any): TimelineSearchRow {
  return {
    rowKind: row.row_kind === "analysis" ? "analysis" : "event",
    analysisJobId: String(row.analysis_job_id),
    processingStatus: String(row.processing_status ?? "completed"),
    processingError: nullableString(row.last_error),
    id: String(row.row_id),
    startedAt: String(row.started_at),
    endedAt: String(row.ended_at),
    durationSeconds: Number(row.duration_seconds ?? 0),
    cameraId: String(row.camera_id),
    cameraName: String(row.camera_name),
    siteId: String(row.site_id),
    siteName: String(row.site_name),
    headline: String(row.headline ?? "Acontecimento registrado"),
    eventType: String(row.event_type ?? "processing"),
    originalEventType: String(row.original_event_type ?? row.event_type ?? "processing"),
    summary: String(row.summary ?? ""),
    confidence: Number(row.confidence ?? 0),
    requiresReview: Boolean(row.requires_review),
    reviewStatus: String(row.review_status ?? "processing"),
    humanVerdict: nullableString(row.human_verdict),
    humanReviewedAt: nullableString(row.human_reviewed_at),
    tags: stringArray(row.tags),
    peopleCount: Number(row.people_count ?? 0),
    vehicleCount: Number(row.vehicle_count ?? 0),
    interactionGroupId: nullableString(row.interaction_group_id),
    isContinuation: Boolean(row.is_continuation),
    interactionEventCount: Number(row.interaction_event_count ?? 0),
    probablePeopleCount: Number(row.probable_people_count ?? 0),
    probableCustomerCount: Number(row.probable_customer_count ?? 0),
    probableStaffCount: Number(row.probable_staff_count ?? 0),
    continuityConfidence: Number(row.continuity_confidence ?? 0),
    operationalSessionId: nullableString(row.operational_session_id),
    sessionType: nullableString(row.session_type),
    sessionStatus: nullableString(row.session_status),
    sessionChapterType: nullableString(row.session_chapter_type),
    sessionChapterOrder: row.session_chapter_order == null ? null : Number(row.session_chapter_order),
    sessionChapterCount: Number(row.session_chapter_count ?? 0),
    sessionDurationSeconds: Number(row.session_duration_seconds ?? 0),
    sessionConfidence: Number(row.session_confidence ?? 0),
    thumbnailAssetId: nullableString(row.thumbnail_asset_id),
  };
}

type ThumbnailAsset = {
  id: string;
  event_id: string | null;
  frame_label: string | null;
  captured_at: string | null;
};

function thumbnailPriority(label: string | null) {
  if (label === "peak") return 0;
  if (label === "start") return 1;
  if (label === "end") return 2;
  if (label === "extra") return 3;
  return 4;
}

export async function normalizeCompletedThumbnails(
  supabase: Awaited<ReturnType<typeof createClient>>,
  rows: TimelineSearchRow[],
) {
  const eventIds = rows
    .filter((row) => row.rowKind === "event")
    .map((row) => row.id);

  if (!eventIds.length) return rows;

  const { data, error } = await supabase
    .from("storage_assets")
    .select("id,event_id,frame_label,captured_at")
    .in("event_id", eventIds)
    .eq("kind", "event_keyframe")
    .eq("mime_type", "image/jpeg")
    .eq("status", "ready")
    .is("deleted_at", null);

  if (error) {
    console.error("Falha ao validar thumbnails da timeline:", error.message);
    return rows;
  }

  const selected = new Map<string, ThumbnailAsset>();

  for (const asset of (data ?? []) as ThumbnailAsset[]) {
    if (!asset.event_id) continue;

    const current = selected.get(asset.event_id);
    if (!current) {
      selected.set(asset.event_id, asset);
      continue;
    }

    const left = thumbnailPriority(asset.frame_label);
    const right = thumbnailPriority(current.frame_label);
    if (left < right) {
      selected.set(asset.event_id, asset);
      continue;
    }

    if (
      left === right &&
      String(asset.captured_at ?? "") < String(current.captured_at ?? "")
    ) {
      selected.set(asset.event_id, asset);
    }
  }

  return rows.map((row) =>
    row.rowKind === "event"
      ? {
          ...row,
          thumbnailAssetId: selected.get(row.id)?.id ?? null,
        }
      : row,
  );
}

/** Uma chamada paginada para qualquer quantidade de câmeras selecionadas. */
export async function searchEventTimeline(
  organizationId: string,
  input: TimelineSearchInput = {},
): Promise<TimelineSearchResult> {
  const supabase = await createClient();
  const cameraIds = (input.cameraIds ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id));

  const { data, error } = await supabase.rpc("search_monitoria_timeline_v3", {
    p_organization_id: organizationId,
    p_from: input.from ?? null,
    p_to: input.to ?? null,
    p_camera_ids: cameraIds.length ? cameraIds : null,
    p_site_id: input.siteId || null,
    p_event_type: input.eventType || null,
    p_review_filter: input.reviewFilter || "all",
    p_apparent_age_group: input.apparentAgeGroup ?? null,
    p_limit: Math.max(1, Math.min(input.limit ?? 24, 200)),
    p_offset: Math.max(0, input.offset ?? 0),
  });

  if (error) {
    console.error("Falha na timeline paginada v3:", error.message);
    return { rows: [], total: 0 };
  }

  const mapped = (data ?? []).map(mapRow);
  const rows = input.skipThumbnails ? mapped : await normalizeCompletedThumbnails(supabase, mapped);

  return {
    rows,
    total: Number((data?.[0] as any)?.total_count ?? 0),
  };
}

/** Match the same RPC, filters and ordering used in the customer list. A scan
 * cap or read failure never produces a neighbor from outside the selection. */
export async function getFilteredEventNavigation(
 organizationId:string,input:TimelineSearchInput,anchor:{id:string;startedAt:string}
):Promise<import("./event-search-data").EventNavigation>{
 const none={previous:null,next:null};
 if(!input.cameraIds?.length)return none;
 let previous:import("./event-search-data").EventNavigationItem|null=null;
 let next:import("./event-search-data").EventNavigationItem|null=null;
 const at=Date.parse(anchor.startedAt);if(!Number.isFinite(at))return none;
 const seen=new Set<string>();
 for(let offset=0;offset<1200;offset+=200){
  const page=await searchEventTimeline(organizationId,{...input,limit:200,offset,skipThumbnails:true});
  if(!page.rows.length)return offset===0||offset>=page.total?{previous,next}:none;
  for(const row of page.rows){
   if(seen.has(row.id))return none;seen.add(row.id);
   if(row.rowKind!=="event"||row.id===anchor.id)continue;
   const t=Date.parse(row.startedAt);
   if(t>at||(t===at&&row.id>anchor.id)){previous={id:row.id,headline:row.headline,startedAt:row.startedAt};continue;}
   next={id:row.id,headline:row.headline,startedAt:row.startedAt};return {previous,next};
  }
  if(offset+page.rows.length>=page.total)return {previous,next};
 }
 return none;
}
