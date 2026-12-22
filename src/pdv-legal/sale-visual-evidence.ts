import {BOM_PRECO_COUNTER_SCOPE,attendedSyndata} from "./syndata-counter-scope";
import {ONII_SHARED_CONTEXT_CODE,ONII_SHARED_CONTEXT_SUMMARY} from "../pdv/onii-archive-plan";
import {legacyCustomerFinal} from "./legacy-multipart-policy";
import {fiscalUnitsComparable} from "./fiscal-quantity";
import {loadSequentialVisualResolution,type SequentialVisualResolution} from "./sequential-visual-review";
import {receiptRecoveryScope,receiptPartProcessing,receiptReviewPending} from "./receipt-processing-state";
import {pdvModulePolicy} from "./module-policy";
import {receiptGallery,type SaleGalleryRole} from "./sale-display-gallery-production-policy";
import {officialCheckoutZoneIds} from "./official-zone-history";
import {loadLocalPdvPreviews,type LocalPdvPreview} from "./local-inference-preview";
import {pdvGeometryForScope,type PdvMediaGeometry} from "./media-geometry";
import {describePublishedCounterReview,interpretStoredSale,summarizeSyndataStoredCounts,type SupplementaryReview} from "./supplementary-review";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {z} from "zod";
import type {PdvMonitoringSale} from "./monitoring-sales";
import {pdvTemporalSequenceSchema} from "./temporal-sequence";
import {contextualProductCandidates,type StoredProductHint,type ProductContext} from "./product-context";
import {parseStoredTemporalVisual} from "./temporal-storage";
import {authorizeTemporalIngestion} from "./temporal-ingestion";
import {resolveTemporalZone,sameTemporalZone} from "./temporal-zone";
import {associatePdvSaleVisuals,pdvSaleWindow,type SaleVisualSequence} from "./sale-visual-association";
import {pdvSaleClipCompleteness} from "./sale-clip-plan";
import {selectPdvRepresentativeFrames,selectPdvSaleThumbnailFrame,summarizePdvTemporalObservation,pdvExcludedObjectKinds,pdvExcludedObjectLabels} from "./sale-evidence-presentation";
import {estimateSimultaneouslyVisibleItems,maximumVisibleEstimate} from "./counter-visible-estimate";
import {pdvReceiptVisualEstimate,countProbablePdvItems,comparePdvSaleItems,type PdvCandidateCount,type PdvVisualComparison} from "./sale-visual-comparison";

export type PdvSaleImage=Readonly<{sessionId:string;evidenceId:string;saleClipId?:never;galleryRole?:never}|{saleClipId:string;sessionId?:never;evidenceId?:never;galleryRole?:SaleGalleryRole}>;
export type PdvSaleVideo=Readonly<{contextOnly?:true}&({assetId:string;startedAt:string;endedAt:string;saleClipId?:never}|{saleClipId:string;startedAt:string;endedAt:string;assetId?:never})>;
export type PdvSaleVisualInfo=Readonly<{
  image:PdvSaleImage|null;images:readonly PdvSaleImage[];
  mediaGeometry?:PdvMediaGeometry;
  videos:readonly PdvSaleVideo[];
  description:string;movements:readonly string[];
  shared:boolean;status:"analyzed"|"pending"|"inconclusive";
  videoStatus?:"ready"|"pending"|"incomplete";
  comparison?:PdvVisualComparison;
  supplementary?:SupplementaryReview|null;
  reviewDirection?:"more"|"less";
  analysisMode?:"shared"|"individual";
  counterReviewDescription?:string;
  simultaneousVisibleItems?:number|null;
  excludedObjects?:readonly string[];
  pilotCounts?:ReturnType<typeof summarizeSyndataStoredCounts>;
  productContext?:readonly ProductContext[];
  localPreview?:LocalPdvPreview;
  reviewPending?:boolean;
}>;
export function pdvSaleFrameHref(image:PdvSaleImage){
  return image.saleClipId?"/api/pdv/sale-clips/"+image.saleClipId+"/frame"+(image.galleryRole?"?position="+image.galleryRole:""):"/api/pdv/temporal/sessions/"+image.sessionId+"/frames/"+image.evidenceId;
}
const storedFrame=z.object({evidenceId:z.string().uuid(),sha256:z.string().regex(/^[a-f0-9]{64}$/),storagePath:z.string()}).passthrough();
type Candidate=SaleVisualSequence&Readonly<{
  images:readonly PdvSaleImage[];description:string;movements:readonly string[];
  status:PdvSaleVisualInfo["status"];analysisMode?:"shared"|"individual";count:PdvCandidateCount|null;simultaneousVisibleItems:number|null;excludedObjectKinds:string[];productHints:readonly StoredProductHint[];
}>;
function describe(raw:unknown,state:string){
  if(state==="exhausted")return {status:"inconclusive" as const,
    description:"As imagens estão disponíveis, mas a leitura automática não foi concluída.",
    movements:[] as string[]};
  const interpretation=summarizePdvTemporalObservation(raw);
  if(!interpretation)return {status:state==="done"?"inconclusive" as const:"pending" as const,
    description:state==="done"?"A análise das imagens não permitiu descrever movimentos com segurança.":"As imagens estão disponíveis e a análise está em andamento.",
    movements:[] as string[]};
  return {status:"analyzed" as const,...interpretation};
}

/**
 * Bounded, read-only integration evidence for already authorized fiscal sales.
 * No customer-facing model diagnostics, costs, guessed product counts or
 * "confirmed" matches. Only persisted media can be offered.
 */
export async function loadPdvSaleVisualEvidence(input:Readonly<{
  organizationId:string;sales:readonly PdvMonitoringSale[];summaryOnly?:boolean;
}>):Promise<Map<string,PdvSaleVisualInfo>>{
  const result=new Map<string,PdvSaleVisualInfo>();
  if(process.env.PDV_TEMPORAL_API_ENABLED!=="true"||
     process.env.PDV_LEGAL_MONITORING_ENABLED!=="true"||
     !input.sales.length||input.sales.length>60)return result;
  const sales=input.sales.filter(sale=>(sale.localReceipt||sale.key.startsWith(encodeURIComponent(input.organizationId)+":"))&&
    !!sale.zoneId&&!!pdvSaleWindow(sale));
  if(!sales.length)return result;
  const windows=sales.map(pdvSaleWindow).filter((v):v is NonNullable<typeof v>=>v!==null);
  const from=new Date(Math.min(...windows.map(w=>w.start))).toISOString();
  const to=new Date(Math.max(...windows.map(w=>w.end))).toISOString();
  const cameraIds=[...new Set(sales.map(s=>s.cameraId))].slice(0,12);
  const admin=createAdminClient();
  try{
    const gate=await admin.from("pdv_temporal_gates").select("enabled")
      .eq("organization_id",input.organizationId).maybeSingle();
    if(gate.error||gate.data?.enabled!==true)return result;
    const earliest=new Date(Math.min(...windows.map(w=>w.start))).toISOString();
    const latest=new Date(Math.max(...windows.map(w=>w.end))).toISOString();
    const receiptMode=process.env.PDV_SALE_CLIPS_ENABLED==="true";
    const geometryAccount=receiptMode&&sales.some(s=>!!s.localReceipt)?await admin.from("billing_accounts").select("metadata").eq("organization_id",input.organizationId).abortSignal(AbortSignal.timeout(3000)).maybeSingle():null;
    const geometryMetadata=geometryAccount&&!geometryAccount.error?geometryAccount.data?.metadata:undefined;

    // Fiscal receipts and their ready media are the source of truth in the
    // dedicated PDV mode. Do not hide a paid sale's verified MP4/JPEG just
    // because a transient lookup in the temporary AI session table fails.
    type ReceiptClip=Readonly<{
      id:string;local_module_id:string|null;branch_code:string;terminal_id:string;sale_id:string;camera_id:string;
      zone_id:string;agent_id:string;content_sha256:string|null;visual_submitted:boolean;part_index:number;part_count:number;status:string;
      requested_start_at:string;requested_end_at:string;ready_at:string|null;byte_size:number|null;preview_sha256:string|null;display_gallery:unknown;expires_at:string;actual_duration_seconds:number|string|null;
      error_code:string|null;analysis_state:string;analysis_summary:string|null;analysis_movements:unknown;
      analysis_probable_items:number|null;analysis_uncertain_tracks:number|null;
      analysis_count_limited:boolean|null;analysis_counter_visible_items:number|null;analysis_excluded_object_kinds:unknown;
    }>;
    let receiptClips:ReceiptClip[]=[];
    if(receiptMode){
      // Exact receipts only: a sparse page (e.g. the server-side review
      // filter over 31 days) must not lose older clips to a time-window cap.
      const saleIds=[...new Set(sales.map(sale=>sale.localReceipt?.saleId??decodeURIComponent(sale.key.split(":")[3]??"")).filter(Boolean))];
      const clips=await admin.from("pdv_sale_clips")
        .select("id,local_module_id,branch_code,terminal_id,sale_id,camera_id,zone_id,agent_id,content_sha256,visual_submitted,part_index,part_count,status,requested_start_at,requested_end_at,ready_at,byte_size,preview_sha256,display_gallery,expires_at,actual_duration_seconds,error_code,analysis_state,analysis_summary,analysis_movements,analysis_probable_items,analysis_uncertain_tracks,analysis_count_limited,analysis_counter_visible_items,analysis_excluded_object_kinds")
        .eq("organization_id",input.organizationId).in("camera_id",cameraIds).in("sale_id",saleIds)
        .gt("expires_at",new Date().toISOString())
        .gte("requested_end_at",earliest).lte("requested_start_at",latest)
        .order("requested_start_at",{ascending:false}).limit(480);
      if(!clips.error&&clips.data)receiptClips=clips.data;
    }

    const localPreviews=await loadLocalPdvPreviews(admin,input.organizationId,receiptClips);
    const sequential=new Map<string,SequentialVisualResolution>();
    const localSales=sales.filter(s=>s.localReceipt&&s.hasPaymentRecord===true&&!s.isReversed&&fiscalUnitsComparable(s.fiscalDetails));
    for(let offset=0;offset<localSales.length;offset+=8)await Promise.all(localSales.slice(offset,offset+8).map(async s=>{
      const decision=await loadSequentialVisualResolution(admin,input.organizationId,s.localReceipt!.moduleId,s.terminalId,s.localReceipt!.saleId);
      if(decision)sequential.set(s.key,decision);
    }));
    // Receipt identity is stable, but the checkout polygon is versioned.
    // Resolve only scopes that actually have a historical clip on this page.
    const historicalZones=new Map<string,string[]>();
    const scopeKey=(s:PdvMonitoringSale)=>[s.cameraId,s.branchCode,s.terminalId,s.zoneId].join(":");
    for(const sale of sales){
      if(sale.localReceipt||!sale.zoneId||historicalZones.has(scopeKey(sale)))continue;
      if(!receiptClips.some(c=>!c.local_module_id&&c.camera_id===sale.cameraId&&c.branch_code===sale.branchCode&&c.terminal_id===sale.terminalId&&c.zone_id!==sale.zoneId))continue;
      historicalZones.set(scopeKey(sale),await officialCheckoutZoneIds(admin,{organizationId:input.organizationId,cameraId:sale.cameraId,branchCode:sale.branchCode,terminalId:sale.terminalId,zoneId:sale.zoneId}));
    }
    const counterReviews=new Map<string,{count:number;description:string}>();
    if(receiptMode){
      const ids=[...new Set(receiptClips.filter(p=>p.status==="ready"&&p.analysis_state==="analyzed"&&p.analysis_counter_visible_items!==null).map(p=>p.id))];
      for(let offset=0;offset<ids.length;offset+=60){
        const rows=await admin.from("pdv_counter_review_runs").select("clip_id,visible_items,snapshots").eq("organization_id",input.organizationId).eq("state","done").not("published_at","is",null).in("clip_id",ids.slice(offset,offset+60)).limit(60);
        if(rows.error||!rows.data)continue;
        for(const row of rows.data){
          const description=describePublishedCounterReview(row.visible_items,row.snapshots);
          if(description)counterReviews.set(row.clip_id,{count:row.visible_items,description});
        }
      }
    }
    // The local attended pilot has an independent second review even when
    // its published count is null. Read its state, not the presence of a count.
    const localReviewStates=new Map<string,{state:string;hash:string;started:string;finished:string|null}>();
    const localReviewIds=[...new Set(receiptClips.filter(p=>p.status==="ready"&&p.analysis_state==="analyzed"&&p.visual_submitted&&p.content_sha256).map(p=>p.id))];
    const control=localReviewIds.length?await admin.from("pdv_counter_review_controls").select("auto_enabled_at").eq("organization_id",input.organizationId).abortSignal(AbortSignal.timeout(3000)).maybeSingle():null;
    const scopedReview=input.organizationId===BOM_PRECO_COUNTER_SCOPE.organizationId;
    const queued=new Set<string>();
    const uncertain=new Set<string>();
    const reviewSessions=new Map<string,{state:string;expires_at:string}>();
    let reviewReadFailed=!!control?.error;
    for(let i=0;i<localReviewIds.length;i+=60){
      const rows=await admin.from("pdv_counter_review_runs").select("clip_id,state,source_video_sha256,created_at,finished_at").eq("organization_id",input.organizationId).eq("is_test",false).in("clip_id",localReviewIds.slice(i,i+60)).abortSignal(AbortSignal.timeout(3000));
      if(rows.error)reviewReadFailed=true;
      else for(const row of rows.data??[])localReviewStates.set(row.clip_id,{state:row.state,hash:row.source_video_sha256,started:row.created_at,finished:row.finished_at});
      if(control?.data?.auto_enabled_at){
        if(scopedReview){
          const ids=localReviewIds.slice(i,i+60);
          const eligible=await admin.rpc("pdv_counter_pending_v2",{p_org:input.organizationId,p_ids:ids}).abortSignal(AbortSignal.timeout(4000));
          if(eligible.error||!Array.isArray(eligible.data))ids.forEach(id=>uncertain.add(id));
          else for(const row of eligible.data)queued.add(row.clip_id);
          continue;
        }
        const sessions=await admin.from("pdv_temporal_sessions").select("session_id,state,expires_at").eq("organization_id",input.organizationId).in("session_id",localReviewIds.slice(i,i+60)).abortSignal(AbortSignal.timeout(3000));
        if(sessions.error)reviewReadFailed=true;
        else for(const row of sessions.data??[])reviewSessions.set(row.session_id,{state:row.state,expires_at:row.expires_at});
      }
    }
    type TemporalRow=Readonly<{
      session_id:string;camera_id:string;sequence:unknown;frames:unknown;
      visual:unknown;state:string;
    }>;
    let sourceRows:TemporalRow[]=[];
    if(receiptMode&&!input.summaryOnly){
      // Only inspect visual sessions with the SAME immutable clip UUID.
      // No nearby-camera search or 200-session scan across other terminals.
      const ids=[...new Set(receiptClips.filter(clip=>clip.status==="ready")
        .map(clip=>clip.id))].slice(0,200);
      for(let cursor=0;cursor<ids.length;cursor+=40){
        const chunk=ids.slice(cursor,cursor+40);
        const source=await admin.from("pdv_temporal_sessions")
          .select("session_id,camera_id,sequence,frames,visual,state")
          .eq("organization_id",input.organizationId)
          .in("camera_id",cameraIds).in("session_id",chunk)
          .gt("expires_at",new Date().toISOString()).limit(40);
        // Best effort only: receipt MP4 and preview remain visible if AI is
        // unavailable, revoked, expired or being recovered.
        if(!source.error&&source.data)sourceRows.push(...source.data);
      }
    }else if(!receiptMode){
      const source=await admin.from("pdv_temporal_sessions")
        .select("session_id,camera_id,sequence,frames,visual,state")
        .eq("organization_id",input.organizationId).in("camera_id",cameraIds)
        .gt("expires_at",new Date().toISOString())
        .gte("sequence->>startedAt",from).lte("sequence->>startedAt",to)
        .order("created_at",{ascending:false}).limit(200);
      if(source.error||!source.data)return result;
      sourceRows=source.data;
    }
    const authorized=new Map<string,boolean>();
    const zones=new Map<string,Awaited<ReturnType<typeof resolveTemporalZone>>>();
    const candidates:Candidate[]=[];
    for(const row of sourceRows){
      const sequence=pdvTemporalSequenceSchema.safeParse(row.sequence);
      const frames=z.array(storedFrame).min(2).max(64).safeParse(row.frames);
      if(!sequence.success||!frames.success||
        sequence.data.organizationId!==input.organizationId||
        sequence.data.cameraId!==row.camera_id||
        sequence.data.sessionId!==row.session_id||
        frames.data.length!==sequence.data.frames.length||
        frames.data.some((frame,i)=>frame.evidenceId!==sequence.data.frames[i]?.evidenceId||
          frame.storagePath!==input.organizationId+"/"+row.session_id+"/"+frame.evidenceId+"/"+frame.sha256+".jpg"))continue;
      const s=sequence.data;
      const terminalKey=[s.cameraId,s.branchId,s.terminalId,s.zoneId,s.localReceipt?.moduleId??"",s.localReceipt?s.sessionId:""].join(":");
      if(!sales.some(sale=>sale.cameraId===s.cameraId&&sale.branchCode===s.branchId&&
        sale.terminalId.toUpperCase()===s.terminalId&&sale.zoneId===s.zoneId&&(!sale.localReceipt?!s.localReceipt:s.localReceipt?.moduleId===sale.localReceipt.moduleId&&s.localReceipt?.saleId===sale.localReceipt.saleId)))continue;
      if(!authorized.has(terminalKey))authorized.set(terminalKey,await authorizeTemporalIngestion(admin,s));
      if(!authorized.get(terminalKey))continue;
      let visual:null|ReturnType<typeof parseStoredTemporalVisual>=null;
      if(row.visual){
        try{visual=parseStoredTemporalVisual(row.visual);}catch{continue;}
      }
      const zoneKey=s.cameraId+":"+s.zoneId+(visual?":"+s.sessionId:"");
      if(!zones.has(zoneKey))zones.set(zoneKey,await resolveTemporalZone(admin,s,{expectedContext:visual?.zoneContext}));
      const zone=zones.get(zoneKey);
      if(!zone||(visual&&!sameTemporalZone(visual.zoneContext,zone.context)))continue;
      const interpretation=describe(visual?.analysis?.result,row.state);
      const count=visual?.analysis.status==="completed"?countProbablePdvItems(visual.analysis.result,s.coverage):null;
      candidates.push({
        sessionId:s.sessionId,cameraId:s.cameraId,branchId:s.branchId,
        terminalId:s.terminalId,zoneId:s.zoneId,startedAt:s.startedAt,endedAt:s.endedAt,
        images:s.frames.map(f=>({sessionId:s.sessionId,evidenceId:f.evidenceId})),
        description:interpretation.description,
        movements:interpretation.movements,status:interpretation.status,count,
        analysisMode:visual?.analysis.status==="completed"?(zone.additionalPolygons?.length?"shared":"individual"):undefined,
        excludedObjectKinds:visual?.analysis.status==="completed"?pdvExcludedObjectKinds(visual.analysis.result,s.frames.map(f=>f.evidenceId)):[],
        simultaneousVisibleItems:visual?.analysis.status==="completed"?estimateSimultaneouslyVisibleItems(visual.analysis.result,s.frames.map(f=>f.evidenceId)):null,
        productHints:visual?.analysis.status==="completed"&&s.localReceipt?(visual.analysis.result?.productTypeHints??[]).filter(h=>new Set(h.evidenceIds).size===2&&h.evidenceIds.every(id=>s.frames.some(f=>f.evidenceId===id))):[],
      });
    }
    const linked=associatePdvSaleVisuals(sales,candidates,3);
    const bySession=new Map(candidates.map(c=>[c.sessionId,c]));
    const clips=receiptMode?null:await admin.from("clip_generation_requests")
      .select("camera_id,storage_asset_id,clip_starts_at,clip_ends_at")
      .eq("organization_id",input.organizationId).in("camera_id",cameraIds)
      .eq("status","ready").gte("clip_ends_at",earliest)
      .lte("clip_starts_at",latest).order("clip_starts_at",{ascending:false}).limit(200);
    type Clip=Readonly<{camera_id:string;storage_asset_id:string|null;clip_starts_at:string;clip_ends_at:string}>;
    let readyClips:Clip[]=[];
    if(clips&&!clips.error&&clips.data?.length){
      const ids=[...new Set(clips.data.map(c=>String(c.storage_asset_id??"")).filter(id=>z.string().uuid().safeParse(id).success))];
      if(ids.length){
        const assets=await admin.from("storage_assets")
          .select("id,camera_id,expires_at").eq("organization_id",input.organizationId)
          .eq("kind","preserved_clip").eq("status","ready").is("deleted_at",null)
          .in("id",ids).limit(200);
        if(!assets.error&&assets.data){
          const valid=new Set(assets.data.filter(a=>!a.expires_at||Date.parse(a.expires_at)>Date.now())
            .map(a=>String(a.id)+":"+String(a.camera_id)));
          readyClips=clips.data.filter(c=>!!c.storage_asset_id&&valid.has(c.storage_asset_id+":"+c.camera_id));
        }
      }
    }
    for(const sale of sales){
      const related=(linked.get(sale.key)??[]).flatMap(link=>{
        const candidate=bySession.get(link.sessionId);
        return candidate?[{...candidate,shared:link.shared}]:[];
      });
      const window=pdvSaleWindow(sale)!;
      const fiscalKey=sale.key.split(":").map(decodeURIComponent);
      const parts=receiptClips.filter(c=>(sale.localReceipt?c.local_module_id===sale.localReceipt.moduleId:!c.local_module_id&&fiscalKey.length===4)&&
        c.branch_code===sale.branchCode&&c.terminal_id.toUpperCase()===sale.terminalId.toUpperCase()&&
        c.sale_id===(sale.localReceipt?.saleId??fiscalKey[3])&&c.camera_id===sale.cameraId&&(c.zone_id===sale.zoneId||(!sale.localReceipt&&historicalZones.get(scopeKey(sale))?.includes(c.zone_id))))
        .sort((a,b)=>a.part_index-b.part_index);
      const complete=parts.length?pdvSaleClipCompleteness({parts:parts.map(p=>({
        partIndex:p.part_index,partCount:p.part_count,status:p.status,
      }))}):(Date.now()-Date.parse(sale.receivedAt)>40*60000?"incomplete":"pending");
      // A partially uploaded sale is never advertised as having a full video.
      const dedicated=complete==="ready"?parts.filter(p=>p.status==="ready"):[];
      const receiptVideos:PdvSaleVideo[]=dedicated.map(p=>({
        saleClipId:p.id,startedAt:p.requested_start_at,endedAt:p.requested_end_at,
        ...(sale.localReceipt?.provider==="onii"&&p.error_code===ONII_SHARED_CONTEXT_CODE?{contextOnly:true as const}:{})
      }));
      const legacyVideos:PdvSaleVideo[]=receiptMode?[]:
        readyClips.filter(clip=>clip.camera_id===sale.cameraId&&
          Date.parse(clip.clip_ends_at)>=window.start&&
          Date.parse(clip.clip_starts_at)<=window.end).slice(0,2)
          .map(clip=>({assetId:String(clip.storage_asset_id),
            startedAt:clip.clip_starts_at,endedAt:clip.clip_ends_at}));
      const videos:readonly PdvSaleVideo[]=[...receiptVideos,...legacyVideos];
      // The new receipt-led mode NEVER reuses a nearby movement session.
      // A shared camera has two POS terminals: only clip UUIDs issued for this
      // exact fiscal receipt may supply AI evidence or customer thumbnails.
      const exact=parts.flatMap(p=>{
        const candidate=bySession.get(p.id);
        return candidate?[{...candidate,shared:false}]:[];
      });
      const displays=receiptMode?exact:related;
      // The temporary AI session is a sampled timeline: take its first,
      // middle and final frame IN ORDER, across all receipt parts. Do not
      // render the 64+ source frames or duplicate the video thumbnail.
      const fallbackImages:PdvSaleImage[]=displays
        .slice().sort((a,b)=>Date.parse(a.startedAt)-Date.parse(b.startedAt))
        .flatMap(c=>c.images);
      const previews:PdvSaleImage[]=parts.filter(p=>p.status==="ready"&&!!p.preview_sha256)
        .map(p=>({saleClipId:p.id}));
      const gallery=complete==="ready"?receiptGallery(dedicated):[];
      const images:PdvSaleImage[]=gallery.length===3?gallery:selectPdvRepresentativeFrames(
        fallbackImages.length?fallbackImages:previews);
      const preferred=displays.find(c=>c.status==="analyzed")??displays[0];
      const persisted=parts.find(p=>p.analysis_state==="analyzed"&&p.analysis_summary) ??
        parts.find(p=>p.analysis_state==="inconclusive"&&p.analysis_summary);
      const bomPrecoPilot=!!sale.localReceipt&&parts.length>0&&parts.every(p=>attendedSyndata(input.organizationId,p));
      const localDescriptions=sale.localReceipt?parts.flatMap(p=>{
        const observation=bySession.get(p.id);
        let description=bomPrecoPilot?(p.analysis_summary??(observation?.status==="analyzed"?observation.description:null)):
          observation?.status==="analyzed"?observation.description:p.analysis_summary;
        if(bomPrecoPilot&&p.analysis_state==="analyzed"&&p.analysis_probable_items===0&&p.analysis_count_limited!==false&&description&&!description.includes("Contagem inconclusiva"))
          description+=" Contagem inconclusiva; não significa ausência de produtos nem perda.";
        if(bomPrecoPilot&&!description)description="Análise deste trecho ainda não disponível.";
        return description?[parts.length>1?"Trecho "+(p.part_index+1)+": "+description:description]:[];
      }):[];
      const localMovements=sale.localReceipt?[...new Set(parts.flatMap(p=>[
        ...(Array.isArray(p.analysis_movements)?p.analysis_movements.filter((m:unknown):m is string=>typeof m==="string"&&m.length<=150):[]),
        ...(bySession.get(p.id)?.movements??[])
      ]))].slice(0,8):[];
      const localStatus=sale.localReceipt&&parts.length?
        complete==="ready"&&parts.every(p=>p.analysis_state==="analyzed")?"analyzed" as const:
        parts.some(p=>p.status==="pending"||p.status==="claimed"||p.status==="retry"||p.status==="ready"&&p.analysis_state==="pending")?"pending" as const:"inconclusive" as const:
        undefined;
      const now=Date.now(),recent=now-Date.parse(sale.receivedAt)<86400000;
      // The same status contract is used for every receipt source. An existing
      // local inference preview owns its own final/review state; unsubmitted
      // legacy footage remains processing only while recovery can still run.
      const sharedContext=receiptVideos.some(v=>v.contextOnly);
      const recoveryScope=receiptRecoveryScope(pdvModulePolicy(geometryMetadata,sale.localReceipt?.moduleId,sale.cameraId));
      const decision=sharedContext?undefined:sequential.get(sale.key);
      const reviewPending=!sharedContext&&(!decision?.joint&&!decision?.matched&&(parts.some(p=>localPreviews.get(p.id)?.status==="pending"||receiptPartProcessing(p,recoveryScope,now,recent)||
        (scopedReview?bomPrecoPilot&&Date.parse(p.expires_at)>now&&(
          queued.has(p.id)||(localReviewStates.get(p.id)?.state==="running"&&localReviewStates.get(p.id)?.hash===p.content_sha256&&!localReviewStates.get(p.id)?.finished&&
          (recent||Date.parse(localReviewStates.get(p.id)?.started??"")>now-360000))||
          (recent&&(uncertain.has(p.id)||reviewReadFailed)&&!localReviewStates.has(p.id))):
        receiptReviewPending(p,localReviewStates.get(p.id),reviewSessions.get(p.id),{
          expected:!!control?.data?.auto_enabled_at&&Date.parse(p.requested_start_at)>=Date.parse(control.data.auto_enabled_at)&&
            (!p.local_module_id||sale.hasPaymentRecord===true&&!sale.isReversed),
          readFailed:reviewReadFailed&&(!!control?.error||!!control?.data?.auto_enabled_at),
          recent,now,
        })))||decision?.thirdPending===true));
      const savedMovements=Array.isArray(persisted?.analysis_movements)?
        persisted.analysis_movements.filter((m:unknown):m is string=>
          typeof m==="string"&&m.length<=150).slice(0,8):null;
      if(!images.length&&!videos.length&&!parts.length)continue;
      const independentByPart=bomPrecoPilot?parts.flatMap(p=>{
        const review=counterReviews.get(p.id);return review&&p.status==="ready"&&p.analysis_state==="analyzed"&&review.count<=Number(p.analysis_counter_visible_items)?[{partIndex:p.part_index,count:review.count}]:[];
      }):[];
      const historicalPilotCounts=bomPrecoPilot?summarizeSyndataStoredCounts({parts,videoReady:complete==="ready",publishedCounts:independentByPart.map(p=>p.count),publishedByPart:independentByPart}):undefined;
      const joint=decision?.joint&&bomPrecoPilot&&complete==="ready"&&fiscalUnitsComparable(sale.fiscalDetails)?{...decision.joint,final:legacyCustomerFinal(decision.joint.final)}:decision?.joint;
      const passLabel=(n:number|null|undefined)=>n==null?"Inconclusiva — quantidade não determinada":`${n} produto(s) identificados na venda completa`;
      const pilotCounts=joint&&complete==="ready"?{first:passLabel(joint.reports[0]?.count??joint.reports[0]?.observed),second:joint.stage>=2?passLabel(joint.reports[1]?.count):"Não necessária — primeira análise compatível",partial:false}:historicalPilotCounts;
      // For local receipts use the same persisted estimate as the period-wide
      // review query; a transient temporal-session fallback cannot qualify a
      // sale for one screen while making it absent from the review filter.
      const estimate=pdvReceiptVisualEstimate(sale.localReceipt?parts:parts.map(p=>({...p,
        analysis_probable_items:p.analysis_probable_items??bySession.get(p.id)?.count?.possibleItems??null,
        analysis_counter_visible_items:p.analysis_counter_visible_items??bySession.get(p.id)?.simultaneousVisibleItems??null,
      })));
      let comparison=comparePdvSaleItems({registeredUnits:sale.registeredUnits,comparableUnits:fiscalUnitsComparable(sale.fiscalDetails),
        cancelledUnits:sale.cancelledUnits,possibleItems:decision?decision.possibleItems:estimate?.possibleItems??null,
        simultaneousItems:estimate?.simultaneousItems,limited:decision?.limited??estimate?.limited??true,videoReady:complete==="ready",isReversed:sale.isReversed,
        hasPaymentRecord:sale.hasPaymentRecord,hasItemCancellation:sale.hasItemCancellation});
      if(!decision?.joint&&sale.localReceipt&&sale.hasPaymentRecord===true&&!sale.isReversed&&complete==="ready"&&parts.some(p=>p.analysis_state!=="analyzed")){
        comparison={...comparison,status:"inconclusive",title:"Análise visual parcial",summary:"Há gravação da venda, mas nem todos os trechos foram interpretados. As observações disponíveis não representam a quantidade total da venda. Confira o vídeo; não há conclusão sobre perda.",possibleItems:null,recommendVideo:false,partialEvidence:true};
      }
      if(sharedContext){
        comparison={...comparison,status:"inconclusive",title:"Gravação do horário informado",summary:ONII_SHARED_CONTEXT_SUMMARY,possibleItems:null,recommendVideo:true,partialEvidence:true};
      }
      if(joint&&complete==="ready"){
        const final=joint.final;
        comparison={...comparison,status:final.state==="compatible"?"no_clear_difference":final.state==="difference"?"possible_difference":"inconclusive",title:final.state==="compatible"?"Compatível":final.state==="difference"?"Divergência":"Revisar estimativa",summary:final.summary,possibleItems:final.found,recommendVideo:final.state!=="compatible",partialEvidence:final.state==="unverified"||final.method==="insufficient_evidence"};
      }
      const modes=exact.map(c=>c.analysisMode);
      const mode=parts.length>0&&modes.length===parts.length&&modes.every(m=>m&&m===modes[0])?modes[0]:undefined;
      const publishedReview=parts.flatMap(p=>{const review=counterReviews.get(p.id);return review&&p.status==="ready"&&p.analysis_state==="analyzed"&&review.count<=Number(p.analysis_counter_visible_items)?[review]:[];}).sort((a,b)=>b.count-a.count)[0];
      const counterDescription=joint?undefined:bomPrecoPilot?publishedReview?.description:
        complete==="ready"&&estimate?.simultaneousItems!=null?parts.flatMap(p=>{const review=counterReviews.get(p.id);return review&&review.count===p.analysis_counter_visible_items&&review.count===estimate.simultaneousItems?[review.description]:[];})[0]:undefined;
      const anchorPreview=parts.length?localPreviews.get(parts[0]!.id):undefined;
      const localPreview:LocalPdvPreview|undefined=complete==="ready"&&joint?{status:"candidate",multipart:true,first:joint.reports[0]?.count??null,second:joint.reports[1]?.count??null,description:joint.final.summary,needsReview:joint.final.state!=="compatible",final:joint.final}:complete==="ready"&&(parts.length===1||anchorPreview?.multipart)?anchorPreview:undefined;
      result.set(sale.key,{
        ...(localPreview?{localPreview}:{}),
        image:selectPdvSaleThumbnailFrame(images,previews[0]??null),images,videos,
         mediaGeometry:pdvGeometryForScope(geometryMetadata,sale),
        // Interpret the existing OpenAI tracks as a concrete narrative, not
        // just a generic summary with movement category labels. A saved
        // summary remains available after the 24h temporary frames expire.
        description:sharedContext?ONII_SHARED_CONTEXT_SUMMARY:joint?.final.summary??(localDescriptions.length?localDescriptions.join(" "):null)??(preferred?.status==="analyzed"?preferred.description:null)??
          persisted?.analysis_summary??preferred?.description??(
          parts.length?"A análise está sendo preparada. Confira o vídeo do atendimento quando disponível.":
          "Há vídeo próximo ao horário, mas a análise visual não foi associada."),
        movements:localMovements.length?localMovements:savedMovements??preferred?.movements??[],
        shared:displays.some(c=>c.shared),
        status:decision?.joint?"analyzed":localStatus??(persisted?.analysis_state==="analyzed"?"analyzed":
          persisted?.analysis_state==="inconclusive"?"inconclusive":
          preferred?.status??"pending"),
        videoStatus:receiptMode?complete:
          videos.length?"ready":"pending",
        comparison,pilotCounts,reviewPending,
        productContext:!input.summaryOnly&&sale.localReceipt&&sale.hasPaymentRecord===true&&!sale.isReversed?contextualProductCandidates(sale.fiscalDetails?.items,exact.filter(e=>e.status==="analyzed").flatMap(e=>e.productHints)):undefined,
        reviewDirection:comparison.status==="possible_difference"&&comparison.possibleItems!==null?(comparison.possibleItems>sale.registeredUnits?"more":"less"):undefined,
        analysisMode:mode,
        counterReviewDescription:counterDescription,
        supplementary:receiptMode&&fiscalUnitsComparable(sale.fiscalDetails)&&!sale.isReversed&&sale.hasPaymentRecord===true?interpretStoredSale({parts,videoReady:complete==="ready",registeredUnits:sale.registeredUnits,hasItemCancellation:sale.hasItemCancellation,cancelledUnits:sale.cancelledUnits,possibleItems:decision?.joint?.final.found??estimate?.possibleItems??null,includePositive:true}):null,
        excludedObjects:pdvExcludedObjectLabels(parts.filter(p=>p.status==="ready").flatMap(p=>[...(Array.isArray(p.analysis_excluded_object_kinds)?p.analysis_excluded_object_kinds:[]),...(bySession.get(p.id)?.excludedObjectKinds??[])])),
        simultaneousVisibleItems:joint?joint.reports[1]?.count??joint.reports[0]?.observed??null:bomPrecoPilot&&pilotCounts?.partial?null:maximumVisibleEstimate(parts.filter(p=>p.status==="ready").flatMap(p=>[p.analysis_counter_visible_items,bySession.get(p.id)?.simultaneousVisibleItems])),
      });
    }
    return result;
  }catch{return result;}
}
