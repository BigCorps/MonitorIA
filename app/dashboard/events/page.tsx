import Link from "next/link";
import { Suspense } from "react";
import { loadRollingActivity } from "@/src/daily-reports/data";
import {activityPeriod,orderedActivitySites,fixedDailySalesModules,type ActivityPeriod} from "@/src/daily-reports/rolling-period";
import reportStyles from "../avisos/relatorios/reports.module.css";
import reportCardStyles from "../avisos/avisos.module.css";
import { redirect } from "next/navigation";
import {createClient} from "@/src/lib/supabase/server";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCameraProfileWorkspace } from "@/src/lib/camera-profile-data";
import {
  getCurrentOrganization,
  getOrganizationSetupCameras,
  getOrganizationSites,
} from "@/src/lib/dashboard-data";
import {
  addDaysToDateOnly,
  dateOnlyToIso,
  siteTimezone,
} from "@/src/lib/event-search-data";
import { searchEventTimeline,normalizeCompletedThumbnails,type TimelineSearchInput } from "@/src/lib/event-timeline-data";
import { EVENT_TYPE_OPTIONS } from "@/src/lib/event-labels";
import { paginationWindow } from "@/src/lib/pagination";
import { getRunningTrialCameraState } from "@/src/lib/trial-camera-state";
import { DashboardSidebar } from "../dashboard-sidebar";
import { AgentStorageWarning } from "../agent-storage-warning";
import { getAgentDiskWarnings } from "@/src/lib/agent-storage-health";
import { CameraMultiSelect } from "../camera-multi-select";
import {
  cameraSelectionCsv,
  parseCameraSelection,
} from "@/src/lib/camera-selection";
import { DashboardSectionTabs } from "../dashboard-section-tabs";
import { EventExportButtons } from "./event-export-buttons";
import { EventList } from "./event-list";
import {loadCheckoutActivityLabels} from "@/src/pdv-legal/checkout-activity-labels";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import { PdvSaleThumbnail } from "./pdv-sale-thumbnail";
import { formatMonitoringDateTime } from "@/src/lib/monitoring-display";
import {loadModuleSalesPage,loadLocalPdvHourlySales,loadLocalPdvBindings,loadLatestDailySalesDate} from "@/src/lib/pdv-module-sales-data";
import { loadPdvMonitoringSales, decodePdvSalesCursor, encodePdvSalesCursor, type PdvMonitoringSnapshot } from "@/src/pdv-legal/monitoring-sales";
import {loadPdvSaleVisualEvidence} from "@/src/pdv-legal/sale-visual-evidence";
import {type PdvReviewFilter} from "@/src/pdv-legal/sales-review-filter";
import {scanPresentationPage,type PresentationPage,type PresentationFilter} from "@/src/pdv-legal/presentation-review-page";
import type {PdvSaleVisualInfo} from "@/src/pdv-legal/sale-visual-evidence";
import {mergePdvTimelinePage} from "@/src/pdv-legal/monitoring-timeline";
import {loadCameraDisplayGeometry} from "@/src/lib/camera-display-geometry";
import { EventsRealtimeRefresh } from "./events-realtime-refresh";
import styles from "./events.module.css";
import disclosureStyles from "./mobile-disclosure.module.css";
import realtimeStyles from "./events-realtime-refresh.module.css";

export const metadata = { title: "Acontecimentos" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function scalar(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function parseChartHour(value:string,timeZone:string) {
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return null;
  const start=Date.parse(value);
  if(!Number.isFinite(start)||new Date(start).toISOString()!==value||start>Date.now()||start<Date.now()-7*86400_000||start%60000!==0)return null;
  if(Number(new Intl.DateTimeFormat("en-US",{timeZone,minute:"numeric"}).format(new Date(start)))!==0)return null;
  return {from:value,to:new Date(start+3600_000).toISOString()};
}

function todayInZone(timeZone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function compactDate(value: string) {
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}/${month}/${year}` : value;
}

function pageHref(current: Record<string, string>, page: number) {
  const params = new URLSearchParams(current);
  params.set("page", String(page));
  return `/dashboard/events?${params.toString()}`;
}

type StarterFrame = {
  cameraId: string;
  cameraName: string;
  siteName: string;
  url: string;
  activeInTrial: boolean;
};

type ActivityMode="sales"|"events"|"all";

async function RollingActivityCard({organizationId,siteId,cameraIds,selectedCameraIds,timeZone,mode,localConnected,integrated,period,toggleParams,dailyModuleIds}:{organizationId:string;siteId:string;cameraIds:string[];selectedCameraIds:string[];timeZone:string;mode:ActivityMode;localConnected:boolean;integrated:boolean;period:ActivityPeriod;toggleParams:Record<string,string>;dailyModuleIds:readonly string[]|null}) {
  if(!cameraIds.length)return null;
  const monthly=period==="month";
  const fixedDaily=dailyModuleIds!==null;
  const fixedDay=fixedDaily?await loadLatestDailySalesDate(dailyModuleIds):undefined;
  const activity=fixedDaily&&!fixedDay?null:await loadRollingActivity(organizationId,siteId||undefined,cameraIds,period,mode,localConnected,fixedDay??undefined).catch(()=>null);
  const now=Date.now();
  const minute=Number(new Intl.DateTimeFormat("en-US",{timeZone,minute:"numeric"}).format(new Date(now)));
  const fallbackStart=monthly?Date.parse(dateOnlyToIso(addDaysToDateOnly(todayInZone(timeZone),-29),timeZone)!):Math.floor(now/60000)*60000-minute*60000-23*3600_000;
  const from=activity?.from??new Date(fallbackStart).toISOString(),to=activity?.to??new Date(now).toISOString();
  // Match the provider selected by the existing timeline. Never add local
  // receipts to a legacy PDV series that the list does not display.
  const hourlyCameraIds=fixedDaily?activity?.fixedCameraIds??[]:cameraIds;
  const local=!monthly&&localConnected&&mode!=="events"&&hourlyCameraIds.length>0?await loadLocalPdvHourlySales({organizationId,cameraIds:hourlyCameraIds,from,to}):null;
  const clock=new Intl.DateTimeFormat("pt-BR",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const dateTime=new Intl.DateTimeFormat("pt-BR",{timeZone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const hours=(activity?.hours??(monthly?[]:Array.from({length:24},(_,i)=>{
    const at=Date.parse(from)+i*3600_000;
    return {startIso:new Date(at).toISOString(),date:"",label:clock.format(at),range:dateTime.format(at)+" – "+dateTime.format(at+3600_000-1),events:0,sales:0};
  }))).map((h,i)=>({...h,sales:localConnected&&!monthly?local?.counts[i]??0:h.sales}));
  const eventsAvailable=activity?.hasEvents===true&&activity.eventComplete;
  const salesAvailable=localConnected&&!monthly?local?.connected===true:activity?.fiscalAvailable===true;
  const available=mode==="sales"?salesAvailable:mode==="events"?eventsAvailable:eventsAvailable&&salesAvailable;
  const label=(mode==="sales"?"Vendas":mode==="events"?"Acontecimentos":"Vendas e acontecimentos")+(monthly?" por dia":" por horário");
  const counts=hours.map(h=>({...h,count:mode==="sales"?h.sales:mode==="events"?h.events:h.sales+h.events})).reverse();
  const peak=Math.max(1,...counts.map(h=>h.count));
  const partial=mode!=="events"&&(localConnected||!activity?.fiscalComplete);
  return (
    <section className={reportCardStyles.card} style={{padding:"12px 16px",minWidth:0}} aria-label={monthly?"Atividade dos últimos 30 dias":"Atividade das últimas 24 horas"}>
      <div className={styles.chartHeader} data-integrated={integrated?"true":undefined}>
        <div className={styles.chartHeading}>
          <h2 style={{fontSize:16,margin:"0 0 4px"}}>{monthly?"Últimos 30 dias":"Últimas 24 horas"}</h2>
          <p style={{fontSize:12,margin:0,color:"var(--dashboard-muted,#526a7d)"}}>{fixedDaily?(activity?activity.period+" · último relatório diário":fixedDay?"Relatório diário indisponível":"Aguardando relatório diário"):activity?.period??dateTime.format(Date.parse(from))+" – "+dateTime.format(Date.parse(to))}</p>
        </div>
        <div className={styles.chartControls} data-integrated={integrated?"true":undefined}>
          {integrated?<nav className={styles.chartPeriod} aria-label="Período do gráfico">{(["day","month"] as const).map(p=><Link key={p} href={"/dashboard/events?"+new URLSearchParams({...toggleParams,activity_period:p})} prefetch={false} scroll={false} aria-current={period===p?"page":undefined} aria-label={p==="day"?"Dia":"Mês"} title={p==="day"?"Dia":"Mês"}><span className={styles.chartFullLabel}>{p==="day"?"Dia":"Mês"}</span><span className={styles.chartShortLabel} aria-hidden="true">{p==="day"?"D":"M"}</span></Link>)}</nav>:null}
          <Link href="/dashboard/avisos/relatorios" className={integrated?"panel-secondary-action "+styles.chartReport:"panel-secondary-action"} aria-label="Relatórios Diários" title="Relatórios Diários"><span className={integrated?styles.chartFullLabel:undefined}>Relatórios Diários</span>{integrated?<svg className={styles.chartShortLabel} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 12h8M8 16h8"/></svg>:null}</Link>
        </div>
      </div>
      <h3 style={{fontSize:13,margin:"6px 0 2px"}}>{label}</h3>
      {available?<div className={reportStyles.chart} style={{gridTemplateColumns:monthly?"repeat(30,minmax(42px,1fr))":"repeat(24,minmax(30px,1fr))",padding:"4px 0 6px"}} aria-label={label} tabIndex={0}>
        {counts.map((h,i)=><Link key={h.startIso} href={"/dashboard/events?"+new URLSearchParams({...(monthly?{activity_period:"month",range:"custom",from:h.date,to:h.date}:{chart_hour:h.startIso}),...(siteId?{site:siteId}:{}),...(selectedCameraIds.length?{cameras:cameraSelectionCsv(selectedCameraIds)}:{}),...(integrated?{stream:mode}:{stream:"events"})})} prefetch={false} scroll={false} className={reportStyles.hour} aria-current={i===0&&!fixedDaily?"time":undefined} style={{color:"inherit",textDecoration:"none",cursor:"pointer",borderRadius:3}} title={"Filtrar: "+h.range+" · "+h.count+" registros"} aria-label={"Filtrar "+label+": "+h.range+" · "+h.count+" registros"+(i===0&&!fixedDaily?(monthly?" · dia atual":" · hora atual"):"")}>
          <span>{monthly&&partial&&h.count===0?"—":h.count}</span>
          <div className={reportStyles.track} style={{height:56}}><div className={reportStyles.bar} style={{height:(h.count/peak*100)+"%"}}/></div>
          <small>{monthly?h.label:h.label.slice(0,2)+"h"}</small>
        </Link>)}
      </div>:<p style={{fontSize:12,margin:"4px 0"}}>Registros temporariamente indisponíveis para esta visualização.</p>}
      {available?<p style={{fontSize:11,margin:"2px 0",color:"var(--dashboard-muted,#526a7d)"}}>{mode==="sales"?"Vendas registradas":mode==="events"?"Acontecimentos analisados":"Vendas registradas + acontecimentos analisados"} · {monthly?"do dia atual ao mais antigo.":fixedDaily?"do último relatório, do horário mais recente ao mais antigo.":"do horário atual ao mais antigo."}{partial?" Cobertura fiscal não verificada integralmente.":""}{monthly?" Somente registros disponíveis no período.":""}</p>:null}
    </section>
  );
}

export default async function EventsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  const [sites, cameras, trialState, rawParams, diskWarnings] = await Promise.all([
    getOrganizationSites(organization.id),
    getOrganizationSetupCameras(organization.id),
    getRunningTrialCameraState(organization.id),
    searchParams,
    getAgentDiskWarnings(organization.id),
  ]);

  const siteId = scalar(rawParams.site);
  const cameraIds = parseCameraSelection(rawParams.cameras ?? rawParams.camera, cameras);
  const timeZone = siteTimezone(sites, siteId);
  const today = todayInZone(timeZone);
  const defaultFrom = addDaysToDateOnly(today, -6);

  const chartHour = parseChartHour(scalar(rawParams.chart_hour),timeZone);
  const chartDate=(iso:string)=>new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(iso));
  const chartClock=(iso:string)=>new Intl.DateTimeFormat("pt-BR",{timeZone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(iso));
  const chartLabel=chartHour?chartClock(chartHour.from)+" – "+chartClock(new Date(Date.parse(chartHour.to)-1).toISOString()):null;
  const customDateRange = Boolean(chartHour)||scalar(rawParams.range) === "custom";
  const requestedFrom = scalar(rawParams.from);
  const requestedTo = scalar(rawParams.to);
  const fromDate = chartHour?chartDate(chartHour.from):customDateRange && requestedFrom ? requestedFrom : defaultFrom;
  const toDate = chartHour?chartDate(new Date(Date.parse(chartHour.to)-1).toISOString()):customDateRange && requestedTo ? requestedTo : today;
  const fromIso=chartHour?.from??dateOnlyToIso(fromDate,timeZone);
  const endIso=chartHour?chartHour.to:dateOnlyToIso(addDaysToDateOnly(toDate,1),timeZone);
  const page = Math.max(1,Math.min(100000,Number.parseInt(scalar(rawParams.page)||"1",10)||1));
  const snapshotRaw=scalar(rawParams.snapshot);
  const snapshot=page>1&&Number.isFinite(Date.parse(snapshotRaw))&&Date.parse(snapshotRaw)<=Date.now()?Date.parse(snapshotRaw):Date.now();
  const toIso=endIso?new Date(Math.min(Date.parse(endIso),snapshot)).toISOString():null;

  const eventType = scalar(rawParams.type);
  const requestedStream=scalar(rawParams.stream);
  const requestedFiscalOnly=eventType==="pdv_sale"||requestedStream==="sales";
  const eventsOnly=!requestedFiscalOnly&&requestedStream==="events";
  const requestedAgeGroup = scalar(rawParams.age);
  const ageGroup =
    requestedAgeGroup === "child" || requestedAgeGroup === "adult"
      ? requestedAgeGroup
      : "";
  const review = scalar(rawParams.review) || "all";
  const pdvFiscalParam=scalar(rawParams.pdv_fiscal);
  const pdvFiscal=(["cancelled","reversed","regular"].includes(pdvFiscalParam)?pdvFiscalParam:"all") as "all"|"cancelled"|"reversed"|"regular";
  const pdvReviewParam=scalar(rawParams.pdv_review);
  const pdvReview=(["difference","review","estimate_review","apparently_ok","missing"].includes(pdvReviewParam)?pdvReviewParam:"all") as PdvReviewFilter;
  const pdvTerminal=scalar(rawParams.pdv_terminal);
  // "Possível inconsistência" is searched on the server across the whole
  // authorized range, one bounded keyset page at a time.
  const requestedPdvServerReview=pdvReview!=="all";
  const pdvCursor=decodePdvSalesCursor(scalar(rawParams.pdv_cursor));
  const limit=20;
  const maxNumberedPage=250;
  const directJump=!requestedPdvServerReview&&page>1&&page<=maxNumberedPage&&!pdvCursor&&!scalar(rawParams.event_offset)&&scalar(rawParams.pdv_done)!=="1";
  const rankLimit=directJump?page*limit:limit;
  const eligibleCameras=cameras.filter(c=>(!siteId||c.siteId===siteId)&&(!cameraIds.length||cameraIds.includes(c.id)));
  const restricted=Boolean(siteId||cameraIds.length);
  const eventScopeOnly=eventsOnly||(!requestedFiscalOnly&&(Boolean(eventType)||Boolean(ageGroup)||review!=="all"));
  const fiscalDone=scalar(rawParams.pdv_done)==="1";
  const scopeOnly=eventScopeOnly||fiscalDone;
  const countExhaustedSales=fiscalDone&&!eventScopeOnly&&pdvReview==="all";
  const readLegacy=(cursor:typeof pdvCursor,filtered=false)=>loadPdvMonitoringSales({
    organizationId:organization.id,historicalEvidence:true,selectedCameraIds:restricted?eligibleCameras.map(c=>c.id):undefined,
    fiscalFilter:pdvFiscal,terminalFilter:pdvTerminal,fromIso,toIso,
    timelinePage:true,timelinePrefixLimit:filtered?40:rankLimit,scopeOnly:scopeOnly&&!countExhaustedSales,countOnly:countExhaustedSales,cursor,
    ...(!filtered?{countDayFromIso:chartHour?.from??dateOnlyToIso(toDate,timeZone)??undefined}:{}),
  });
  const readEvidence=(sales:readonly import("@/src/pdv-legal/monitoring-sales").PdvMonitoringSale[])=>
    loadPdvSaleVisualEvidence({organizationId:organization.id,sales,summaryOnly:true});
  let reviewPage:PresentationPage|null=null;
  const legacyPdv:PdvMonitoringSnapshot=(!restricted||eligibleCameras.length)?
    requestedPdvServerReview&&!scopeOnly
      ?(reviewPage=await scanPresentationPage({cursor:pdvCursor,filter:pdvReview as PresentationFilter,limit,read:cursor=>readLegacy(cursor,true),evidence:readEvidence}))
      :await readLegacy(pdvCursor)
    :{connected:false,sales:[]};
  const localBindings=await loadLocalPdvBindings({organizationId:organization.id,cameraIds:eligibleCameras.map(c=>c.id)});
  const localPdvCameraIds=[...new Set(localBindings.map(b=>b.cameraId))];
  const localTerminals=[...new Set(localBindings.map(b=>b.terminalId))].sort((a,b)=>a.localeCompare(b,"pt-BR",{numeric:true}));
  const localConnected=localBindings.length>0&&!legacyPdv.connected;
  const pdvServerReview=requestedPdvServerReview&&(legacyPdv.connected||localConnected);
  // Both receipt sources implement the same monitoring snapshot. Load only
  // the bounded fiscal prefix/cursor needed by the existing merged timeline.
  const readLocal=async(cursor:typeof pdvCursor,filtered=false):Promise<PdvMonitoringSnapshot>=>{
    const localReceiptPage=await loadModuleSalesPage({organizationId:organization.id,cameraIds:localPdvCameraIds,from:fromIso,to:toIso,
      terminal:pdvTerminal,fiscal:pdvFiscal,limit:scopeOnly?1:filtered?40:rankLimit,cursor:scopeOnly?null:cursor});
    const sales=scopeOnly?[]:(localReceiptPage?.sales??[]).flatMap(s=>{
      const sale=localMonitoringSale(s,eligibleCameras.find(c=>c.id===s.cameraId)?.name??"Câmera",localBindings.filter(b=>b.cameraId===s.cameraId).length);
      return sale?[sale]:[];
    });
    const failed=!localReceiptPage||(!scopeOnly&&sales.length!==localReceiptPage.sales.length);
    return {connected:true,cameraIds:localPdvCameraIds,terminals:localTerminals.map(id=>({id,label:"Caixa "+id})),
      sales:failed?[]:sales,totalSalesCount:failed?null:localReceiptPage?.total??(scopeOnly?0:null),
      nextCursor:scopeOnly||failed?null:localReceiptPage?.nextCursor??null,reviewScope:failed?"recent_only":"server_range"};
  };
  const pdv:PdvMonitoringSnapshot=localConnected?(!scopeOnly||countExhaustedSales?
      pdvServerReview&&!scopeOnly?(reviewPage=await scanPresentationPage({cursor:pdvCursor,filter:pdvReview as PresentationFilter,limit,read:cursor=>readLocal(cursor,true),evidence:readEvidence})):await readLocal(pdvCursor)
      :{connected:true,cameraIds:localPdvCameraIds,terminals:localTerminals.map(id=>({id,label:"Caixa "+id})),sales:[],totalSalesCount:0,nextCursor:null})
    :legacyPdv;
  const localPageUnavailable=localConnected&&!pdvServerReview&&pdv.reviewScope==="recent_only";
  // Organization-level visual layout must not jump when a filter selects
  // a conventional/unconnected camera. Preserve the selected stream contract.
  const integratedLayout=pdv.connected||restricted&&(
    (await loadPdvMonitoringSales({organizationId:organization.id,fromIso,toIso,scopeOnly:true,historicalEvidence:true})).connected||
    (await loadLocalPdvBindings({organizationId:organization.id,cameraIds:cameras.map(c=>c.id)})).length>0);
  const period=activityPeriod(scalar(rawParams.activity_period),integratedLayout);
  const localPdvOnly=localPdvCameraIds.length>0&&eligibleCameras.every(c=>localPdvCameraIds.includes(c.id));
  const pdvFiltersActive=pdv.connected&&!scopeOnly&&(pdvReview!=="all"||pdvFiscal!=="all"||Boolean(pdvTerminal));
  const fiscalOnly=eventType==="pdv_sale"||(pdv.connected&&!eventScopeOnly&&requestedStream!=="all");
  const activeStream=eventScopeOnly?"events":fiscalOnly?"sales":"all";
  const eventCameraIds=eligibleCameras.map(c=>c.id);
  const rankJump=directJump&&pdv.connected&&!eventScopeOnly;
  const eventOffset=rankJump?0:pdv.connected&&!eventScopeOnly?Math.max(0,Math.min(2_000_000,Number.parseInt(scalar(rawParams.event_offset)||"0",10)||0)):(page-1)*limit;
  // On numbered jumps only, retrieve bounded prefixes of lightweight rows.
  // Preserve source order, never load thumbnails or visual sessions for skipped rows.
  const suppressEvents=fiscalOnly||(!eventScopeOnly&&((localConnected&&!!pdvTerminal)||(fiscalDone&&(pdvReview!=="all"||pdvFiscal!=="all"||!!pdvTerminal))||pdvFiltersActive))||!eventCameraIds.length;
  const eventQuery:TimelineSearchInput={from:fromIso,to:toIso,cameraIds:restricted?eventCameraIds:[],siteId,eventType:eventType==="pdv_sale"?null:eventType,reviewFilter:review,apparentAgeGroup:ageGroup||null};
  const batchLimit=rankJump?Math.min(rankLimit,200):limit;
  let result=suppressEvents?{rows:[],total:0}:await searchEventTimeline(organization.id,{...eventQuery,limit:batchLimit,offset:eventOffset,skipThumbnails:rankJump});
  let rankUnavailable=localPageUnavailable;
  if(rankJump&&!suppressEvents){
    const rows=[...result.rows],total=result.total,target=Math.min(rankLimit,total);
    while(rows.length<target){
      const batch=await searchEventTimeline(organization.id,{...eventQuery,limit:Math.min(200,target-rows.length),offset:rows.length,skipThumbnails:true});
      if(!batch.rows.length||batch.total!==total){rankUnavailable=true;break;}
      rows.push(...batch.rows);
    }
    result={rows,total};
    if(rows.length<target||new Set(rows.map(row=>row.id)).size!==rows.length)rankUnavailable=true;
  }
  if(rankJump&&(pdv.reviewScope==="recent_only"||(pdv.nextCursor&&pdv.sales.length<rankLimit)))rankUnavailable=true;
  if(eventOffset>0&&!result.rows.length&&!suppressEvents){
    const probe=await searchEventTimeline(organization.id,{...eventQuery,limit:1,offset:0,skipThumbnails:true});
    result={rows:[],total:probe.total};
  }
  const consumed=rankUnavailable?[]:mergePdvTimelinePage(result.rows,pdv.sales,rankJump?rankLimit:limit);
  const merged=rankJump?consumed.slice((page-1)*limit):consumed;
  const consumedEvents=consumed.filter(item=>item.kind==="event").length;
  const consumedSales=consumed.flatMap(item=>item.kind==="sale"&&item.sale?[item.sale]:[]);
  const selectedRows=merged.flatMap(item=>item.kind==="event"&&item.eventIndex!==undefined?[result.rows[item.eventIndex]!]:[]);
  const visibleCameraRows=rankJump&&selectedRows.length?await normalizeCompletedThumbnails(await createClient(),selectedRows):selectedRows;
  const selectedSales=merged.flatMap(item=>item.kind==="sale"&&item.sale?[item.sale]:[]);
  const checkoutActivityPromise=pdv.connected?loadCheckoutActivityLabels(organization.id,visibleCameraRows.filter(r=>r.rowKind==="event"&&r.confidence>=0.7&&!r.requiresReview&&r.operationalSessionId&&["completed","closed_by_inactivity"].includes(r.sessionStatus??""))):Promise.resolve(new Set<string>());
  const pdvVisual:Map<string,PdvSaleVisualInfo>=reviewPage?.reviewVisuals??(selectedSales.length
    ?await readEvidence(selectedSales):new Map());
  // Every filtered sale was matched by the same presentation used by the card.
  const pdvVisibleSales=selectedSales;
  const pdvTotal=pdvReview==="all"?pdv.totalSalesCount:null;
  const pdvDayTotal=pdv.selectedDaySalesCount;
  const pdvCountKnown=typeof pdvTotal==="number";
  const pdvReviewTotal=pdvServerReview&&"reviewTotal" in pdv&&typeof pdv.reviewTotal==="number"?pdv.reviewTotal:null;
  const pdvHeading=eventScopeOnly?"Acontecimentos de câmera":pdvCountKnown
    ?pdvTotal+" venda"+(pdvTotal===1?"":"s")+" do PDV"+
      (chartHour?" no horário selecionado":fromDate===toDate?" em "+compactDate(toDate):
        " no período"+(typeof pdvDayTotal==="number"?
          " · "+pdvDayTotal+" em "+compactDate(toDate):""))
    :pdvServerReview
      ?(pdvReviewTotal??pdvVisibleSales.length)+" venda"+((pdvReviewTotal??pdvVisibleSales.length)===1?"":"s")+
        (pdvReview==="difference"?" com possível inconsistência":pdvReview==="review"?" para revisão":pdvReview==="estimate_review"?" para revisar estimativa":pdvReview==="apparently_ok"?" compatíveis":" sem vídeo")+(pdvReviewTotal!==null?" no período":" nesta página")
    :pdvVisibleSales.length+" venda"+(pdvVisibleSales.length===1?"":"s")+" recente"+
      (pdvVisibleSales.length===1?"":"s")+(pdvReview!=="all"?" com esse filtro":" do PDV");
  const totalPages = Math.max(1, Math.ceil(result.total / limit));
  const preserved:Record<string,string> = {
    ...(period==="month"?{activity_period:"month"}:{}),
    ...(chartHour?{chart_hour:chartHour.from}:customDateRange
      ? { range: "custom", from: fromDate, to: toDate }
      : {}),
    ...(siteId ? { site: siteId } : {}),
    ...(cameraIds.length ? { cameras: cameraSelectionCsv(cameraIds) } : {}),
    ...(eventType ? { type: eventType } : {}),
    ...(pdv.connected||requestedStream?{stream:activeStream}:{}),
    ...(ageGroup ? { age: ageGroup } : {}),
    ...(review !== "all" ? { review } : {}),
    ...(pdv.connected && pdvFiscal !== "all" ? { pdv_fiscal: pdvFiscal } : {}),
    ...(pdv.connected && pdvReview !== "all" ? { pdv_review: pdvReview } : {}),
    ...((pdv.connected||localConnected) && pdvTerminal ? { pdv_terminal: pdvTerminal } : {}),
  };
  // Each source advances only by the records actually consumed by the merged
  // page. The next page therefore cannot skip sales displaced by newer events.
  const lastSale=consumedSales.at(-1);
  const moreSales=!scopeOnly&&(consumedSales.length<pdv.sales.length||!!pdv.nextCursor);
  const nextSaleCursor=consumedSales.length<pdv.sales.length
    ?(lastSale?{receivedAt:lastSale.receivedAt,key:lastSale.key}:pdvCursor)
    :pdv.nextCursor??null;
  const moreEvents=eventOffset+consumedEvents<result.total;
  const pdvNextHref=pdv.connected&&!rankUnavailable&&(moreSales||moreEvents)
    ?"/dashboard/events?"+new URLSearchParams({...preserved,page:String(page+1),snapshot:new Date(snapshot).toISOString(),
       event_offset:String(eventOffset+consumedEvents),
       ...(nextSaleCursor?{pdv_cursor:encodePdvSalesCursor(nextSaleCursor)}:{}),
       ...(!moreSales?{pdv_done:"1"}:{})}).toString()
    :null;
  const pdvFirstHref=pdv.connected&&(page>1||pdvCursor)
    ?"/dashboard/events?"+new URLSearchParams(preserved).toString():null;
  // Only show a denominator when the existing authorized count is exact.
  // Other visual filters scan bounded pages; their total is not yet known.
  const countedSales=eventScopeOnly?0:pdvServerReview?pdvReviewTotal:pdvReview==="all"?pdvTotal:null;
  const countedTotal=typeof countedSales==="number"?Math.max(1,Math.ceil((countedSales+result.total)/limit)):null;
  const exactMixedPages=countedTotal!==null&&countedTotal>=page&&(!pdvNextHref||countedTotal>page)&&pdv.reviewScope!=="recent_only"?countedTotal:null;
  const pageLabel=pdv.connected?`Página ${page}${exactMixedPages!==null?` de ${exactMixedPages}`:""}`:`Página ${page} de ${totalPages}`;
  const unitHref=(id:string)=>"/dashboard/events?"+new URLSearchParams({
    ...(period==="month"?{activity_period:"month"}:{}),
    ...(customDateRange&&!chartHour?{range:"custom",from:fromDate,to:toDate}:{}),
    ...(id?{site:id}:{}),
    ...(requestedStream?{stream:requestedStream}:{}),
  }).toString();
  const streamHref=(stream:string)=>"/dashboard/events?"+new URLSearchParams({
    ...(period==="month"?{activity_period:"month"}:{}),
    ...(chartHour?{chart_hour:chartHour.from}:customDateRange?{range:"custom",from:fromDate,to:toDate}:{}),
    ...(siteId?{site:siteId}:{}),...(cameraIds.length?{cameras:cameraSelectionCsv(cameraIds)}:{}),stream,
  }).toString();
  const displaySites=integratedLayout?orderedActivitySites(sites,cameras):sites;
  const chartToggleParams={...preserved};
  delete chartToggleParams.activity_period;
  const mediaGeometry=await loadCameraDisplayGeometry(organization.id,[...new Set(visibleCameraRows.map(row=>row.cameraId))]);
  const paginationPreserved={...preserved,snapshot:new Date(snapshot).toISOString()};
  const optionalFilterCount = [
    customDateRange ? "datas" : "",
    siteId,
    cameraIds.length ? "cameras" : "",
    eventType,
    ageGroup,
    review !== "all" ? review : "",
    pdv.connected && pdvFiscal!=="all" ? pdvFiscal : "",
    pdv.connected && pdvReview!=="all" ? pdvReview : "",
    (pdv.connected||localConnected) ? pdvTerminal : "",
  ].filter(Boolean).length;
  const numberedTotal=pdv.connected?exactMixedPages:totalPages;
  const numberedNavigation=!pdv.connected||(numberedTotal!==null&&page<=maxNumberedPage&&!rankUnavailable);
  const numberedWindow=paginationWindow(page,Math.min(numberedTotal??1,pdv.connected?maxNumberedPage:Number.MAX_SAFE_INTEGER),5);
  const numberedHref=(target:number)=>target===page+1&&pdv.connected&&pdvNextHref&&(!pdvServerReview||target>maxNumberedPage)?pdvNextHref:pageHref(paginationPreserved,target);
  const activeTrialCameraIds = new Set(trialState.cameraIds);

  let starterFrame: StarterFrame | null = null;
  if (!pdv.connected && !localPdvOnly && result.total === 0 && page === 1 && !fiscalOnly && !chartHour) {
    const starterCameras = cameraIds.length
      ? cameras.filter((camera) => cameraIds.includes(camera.id))
      : trialState.running && activeTrialCameraIds.size
        ? cameras.filter((camera) => activeTrialCameraIds.has(camera.id))
        : cameras;

    for (const camera of starterCameras.filter(c=>!siteId||c.siteId===siteId).slice(0, 2)) {
      try {
        const workspace = await getCameraProfileWorkspace(organization.id, camera.id);
        if (workspace.latestProfile && workspace.frame?.url) {
          starterFrame = {
            cameraId: camera.id,
            cameraName: camera.name,
            siteName: camera.siteName,
            url: workspace.frame.url,
            activeInTrial:
              trialState.running && activeTrialCameraIds.has(camera.id),
          };
          break;
        }
      } catch (error) {
        console.error(
          "Falha ao carregar imagem inicial dos acontecimentos:",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  return (
    <main className="dashboard-shell">
      <DashboardSidebar
        organizationName={organization.name}
        userEmail={user.email}
        active="events"
      />

      <section className="dashboard-content">
        <header className="dashboard-header">
          <div>
            <span className="dashboard-eyebrow">
              ACONTECIMENTOS · {organization.name.toUpperCase()}
            </span>
            <h1>O que aconteceu</h1>
            <p>
              Consulte os acontecimentos analisados, veja as imagens
              relacionadas e corrija uma análise quando necessário.
            </p>
          </div>

          <Link className="panel-primary-action" href="/dashboard/search">
            Perguntar à Pesquisa IA
          </Link>
        </header>

        <AgentStorageWarning warnings={diskWarnings} />

        <DashboardSectionTabs group="monitoring" />

        {sites.length>1?<nav aria-label="Estabelecimento" className={integratedLayout?styles.unitFilters:styles.unitSelector} data-even-sites={integratedLayout&&sites.length%2===0?"true":undefined} data-three-fit={integratedLayout&&(sites.length+1)%3===0?"true":undefined} data-three-sites={integratedLayout&&sites.length%3===0?"true":undefined}>
          {[{id:"",name:"Todos os locais"},...displaySites].map(site=><Link key={site.id||"all"} href={unitHref(site.id)} prefetch={false} scroll={false} aria-current={siteId===site.id?"page":undefined} data-all-sites={!site.id?"true":undefined} className={integratedLayout?undefined:siteId===site.id?"panel-primary-action":"panel-secondary-action"} style={integratedLayout?undefined:{padding:"8px 14px",borderRadius:10}}>{site.name}</Link>)}
        </nav>:null}
        <Suspense key={siteId+":"+activeStream+":"+cameraSelectionCsv(cameraIds)+":"+period} fallback={null}>
          <RollingActivityCard organizationId={organization.id} siteId={siteId} cameraIds={eligibleCameras.map(c=>c.id)} selectedCameraIds={cameraIds} timeZone={timeZone} mode={pdv.connected?activeStream:"events"} localConnected={localConnected} integrated={integratedLayout} period={period} toggleParams={chartToggleParams} dailyModuleIds={fixedDailySalesModules(localBindings,activeStream,period,localConnected)}/>
        </Suspense>

        {pdv.connected?<nav className={styles.streamSelector} aria-label="Exibir registros">
          {([{key:"sales",label:"Vendas"},{key:"events",label:"Eventos"},{key:"all",label:"Tudo"}] as const).map(item=><Link key={item.key} href={streamHref(item.key)} prefetch={false} scroll={false} aria-current={activeStream===item.key?"page":undefined}>{item.label}</Link>)}
        </nav>:null}

        {scalar(rawParams.deleted) === "1" ? (
          <div className={styles.successMessage}>
            Acontecimento removido da linha do tempo.
          </div>
        ) : null}

        <details
          open
          className={`${disclosureStyles.disclosure} ${disclosureStyles.filterDisclosure}`}
        >
          <summary className={disclosureStyles.summary}>
            <span className={disclosureStyles.summaryCopy}>
              <span>FILTROS</span>
              <strong>{chartLabel??`${compactDate(fromDate)} até ${compactDate(toDate)}`}</strong>
              <small>
                {optionalFilterCount
                  ? `${optionalFilterCount} filtro${optionalFilterCount === 1 ? "" : "s"} adicional${optionalFilterCount === 1 ? "" : "is"} ativo${optionalFilterCount === 1 ? "" : "s"}`
                  : "Período automático · todos os locais, fontes e tipos"}
              </small>
            </span>
            <span className={disclosureStyles.chevron} aria-hidden="true">⌄</span>
          </summary>

          <div className={disclosureStyles.content}>
            {chartHour?<div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,flexWrap:"wrap",marginBottom:12}}><span>Horário selecionado: {chartLabel}</span><Link href={unitHref(siteId)} className="panel-secondary-action" scroll={false}>Limpar horário</Link></div>:null}
            <form
              id="events-filter-form"
              className={`${styles.filters} ${disclosureStyles.filterForm}`}
              method="get"
            >
              {pdv.connected||requestedStream?<input type="hidden" name="stream" value={activeStream}/>:null}
              {period==="month"?<input type="hidden" name="activity_period" value="month"/>:null}
              {!pdv.connected&&eventType==="pdv_sale"?<input type="hidden" name="type" value="pdv_sale"/>:null}
              <input
                type="hidden"
                name="range"
                value={customDateRange ? "custom" : "auto"}
              />
              <label>
                <span>De</span>
                <input type="date" name="from" defaultValue={fromDate} />
              </label>
              <label>
                <span>Até</span>
                <input type="date" name="to" defaultValue={toDate} />
              </label>
              {sites.length>1?<input type="hidden" name="site" value={siteId}/>:<label>
                <span>Local</span>
                <select name="site" defaultValue={siteId}>
                  <option value="">Todos os locais</option>
                  {sites.map((site) => (
                    <option key={site.id} value={site.id}>{site.name}</option>
                  ))}
                </select>
              </label>}
              <CameraMultiSelect cameras={cameras.filter(c=>!siteId||c.siteId===siteId).map(({id,name,sourceKind})=>({id,name,sourceKind}))} selectedIds={cameraIds} />
              {pdv.connected&&!eventScopeOnly?<>
                <label><span>Caixa</span>
                  <select name="pdv_terminal" defaultValue={pdvTerminal}>
                    <option value="">Todos os caixas</option>
                    {(pdv.terminals??[]).map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                </label>
                <label><span>Situação fiscal</span>
                  <select name="pdv_fiscal" defaultValue={pdvFiscal}>
                    <option value="all">Todas as vendas</option>
                    <option value="cancelled">Com itens cancelados</option>
                    <option value="reversed">Vendas estornadas</option>
                    <option value="regular">Sem cancelamentos ou estornos</option>
                  </select>
                </label>
                <label><span>Conferência visual</span>
                  <select name="pdv_review" defaultValue={pdvReview}>
                    <option value="all">Todas as situações</option>
                    <option value="difference">Possível inconsistência</option>
                    <option value="review">Precisam de revisão</option>
                    <option value="estimate_review">Revisar estimativa</option>
                    <option value="missing">Vídeo indisponível ou incompleto</option>
                    <option value="apparently_ok">Sem diferença aparente</option>
                  </select>
                </label>
              </>:null}
              {!pdv.connected||!fiscalOnly?<><label>
                <span>Tipo</span>
                <select name="type" defaultValue={eventType}>
                  <option value="">Todos os tipos</option>
                  {!pdv.connected?<option value="pdv_sale">Venda registrada no PDV</option>:null}
                  {EVENT_TYPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>Classificação visual</span>
                <select name="age" defaultValue={ageGroup}>
                  <option value="">Todas</option>
                  <option value="child">Provável criança</option>
                  <option value="adult">Provável adulto</option>
                </select>
              </label>
              <label>
                <span>Avaliação</span>
                <select name="review" defaultValue={review}>
                  <option value="all">Todos, exceto irrelevantes</option>
                  <option value="pending">Pendentes</option>
                  <option value="required">Precisam de revisão</option>
                  <option value="reviewed">Já avaliados</option>
                  <option value="useful">Confirmados como corretos</option>
                  <option value="incorrect">Classificação corrigida</option>
                  <option value="irrelevant">Marcados como irrelevantes</option>
                </select>
              </label>
              </>:null}
              <button type="submit">Aplicar filtros</button>
            </form>
          </div>
        </details>

        {<div className={styles.resultHeading}>
          <div>
            <span>{pdv.connected&&!eventScopeOnly?(fiscalOnly?"VENDAS · INTEGRAÇÃO PDV":"VENDAS E ACONTECIMENTOS"):"ACONTECIMENTOS · CÂMERA E INTEGRAÇÕES CONECTADAS"}</span>
            <h2>{pdv.connected
              ? pdvHeading+
                (eventScopeOnly?" · "+result.total+" registros no período":visibleCameraRows.length?" · "+visibleCameraRows.length+" acontecimentos nesta página":"")
              : result.total+" registro"+(result.total===1?"":"s")+" de câmera"}
            </h2>
            <p className={styles.resultNote}>
              {pdv.connected&&!eventScopeOnly
                ?"Cada venda reúne os dados do caixa e as imagens registradas no mesmo período. Abra a venda para revisar a análise e o vídeo disponível."
                :"Acompanhe os acontecimentos da câmera e suas evidências visuais."}
              {pdv.connected&&pdvCountKnown&&pdvTotal>pdv.sales.length
                ?" Exibindo "+pdvVisibleSales.length+" vendas nesta página, sem limitar a contagem total.":""}
              {pdv.connected&&pdvServerReview
                ?(pdv.reviewScope==="recent_only"
                  ?" Não foi possível consultar todo o período agora; a lista pode estar incompleta. Tente novamente em instantes."
                  :" A busca usa o mesmo resultado exibido no cartão, antes da paginação, respeitando o período e os caixas selecionados. Quando houver mais registros, avance para a próxima página. Uma divergência é indicativa, não comprovação de perda.")
                :""}
              {pdvReviewTotal!==null&&pdvReviewTotal>pdvVisibleSales.length?" Exibindo "+pdvVisibleSales.length+" nesta página; consulte as vendas mais antigas para ver as demais.":""}
              {pdv.connected&&pdvReview!=="all"&&!pdvServerReview
                ?" A conferência visual é aplicada às vendas desta página; navegue para consultar as demais.":""}
              {pdv.connected&&!scopeOnly&&pdvReview==="all"&&!pdvCountKnown
                ?" A contagem total está temporariamente indisponível.":""}
            </p>
          </div>
          <div className={realtimeStyles.headingMeta}>
            <small>{pageLabel}</small>
            <EventsRealtimeRefresh
              organizationId={organization.id}
              autoDateRange={!customDateRange}
              pdvMonitoringEnabled={(pdv.connected||localConnected)&&!scopeOnly}
              localPdvRealtimeEnabled={localConnected}
              selectedCameraIds={restricted?eligibleCameras.map(c=>c.id):undefined}
              historicalPage={page>1||!!pdvCursor}
              automaticFromDate={defaultFrom}
              automaticToDate={today}
            />
          </div>
        </div>}

        {rankUnavailable?<p role="status" className={styles.resultNote}>Não foi possível localizar esta página com segurança. Volte à primeira página ou tente novamente.</p>:null}
        {visibleCameraRows.length || pdvVisibleSales.length ? (
          <EventList
            rows={visibleCameraRows}
            integratedLayout={pdv.connected}
            checkoutActivityIds={await checkoutActivityPromise}
            mediaGeometry={mediaGeometry}
            pdvSales={pdvVisibleSales}
            pdvVisual={pdvVisual}
            pdvClockCalibrated={process.env.PDV_LEGAL_CLOCK_CALIBRATED==="true"}
            timezone={timeZone}
            detailParams={{ ...preserved, ...(fromIso&&toIso?{nav_from:fromIso,nav_to:toIso}:{}), page: String(page),...(page>1?{snapshot:new Date(snapshot).toISOString(),...(!rankJump?{event_offset:String(eventOffset)}:{}),...(pdvCursor?{pdv_cursor:encodePdvSalesCursor(pdvCursor)}:{}),...(scalar(rawParams.pdv_done)==="1"?{pdv_done:"1"}:{})}:{}) }}
          />
        ) : !pdv.connected&&starterFrame ? (
          <section className={styles.card}>
            <div className={styles.thumbnail}>
              <img src={starterFrame.url} alt={`Imagem inicial da câmera ${starterFrame.cameraName}`} />
              <span>Imagem de referência</span>
            </div>
            <div className={styles.cardBody}>
              <div className={styles.cardHeading}>
                <div>
                  <span>
                    {starterFrame.activeInTrial
                      ? "CÂMERA ATIVA NO TESTE"
                      : "CÂMERA CONFIGURADA"}
                  </span>
                  <h2>{starterFrame.cameraName} está pronta</h2>
                </div>
              </div>
              <p>
                Esta é a imagem de referência da câmera {starterFrame.cameraName}
                {sites.length > 1 && starterFrame.siteName
                  ? ` · Local: ${starterFrame.siteName}`
                  : ""}. A MonitorIA já conhece este ambiente e
                {starterFrame.activeInTrial
                  ? " está acompanhando esta câmera durante o período de teste."
                  : " está pronto para acompanhar esta câmera quando o monitoramento estiver ativo."}
                {" "}Esta imagem é apenas a referência de configuração e não conta como
                acontecimento. Os registros aparecerão aqui após um movimento relevante
                terminar e ser analisado.
              </p>
              <div className={styles.meta}>
                <span>Perfil salvo</span>
                {starterFrame.activeInTrial ? (
                  <span>Monitorando no teste</span>
                ) : (
                  <span>Pronta para ativação</span>
                )}
              </div>
            </div>
          </section>
        ) : (
          <EventList
            rows={[]}
            timezone={timeZone}
            emptyMessage={chartHour?"Nenhum registro encontrado no horário selecionado.":pdv.connected?(pdvNextHref?"Nenhum registro desta página corresponde ao filtro. Consulte a próxima página.":"Nenhum registro corresponde aos filtros."):"A MonitorIA está acompanhando as câmeras. Os primeiros acontecimentos aparecerão aqui assim que forem recebidos."}
          />
        )}

        <div className={styles.timelineFooter}>
        <EventExportButtons
          total={result.total}
          includeFiscal={true}
          filters={{from:fromDate,to:toDate,site:siteId,camera:cameraIds.length===1?cameraIds[0]:"",type:pdv.connected?"":eventType,review:pdv.connected?"all":review}}
          multiCameraSelection={cameraIds.length>1}
          disabledReason={chartHour?"Limpe o horário para exportar o período por dia.":null}
        />
        {pdv.connected&&!numberedNavigation ? (
          <nav className={styles.pagination} aria-label="Paginação de registros">
            {pdvFirstHref ? (
              <Link className={styles.paginationDirection} prefetch={false} href={pdvFirstHref}>← Mais recentes</Link>
            ) : (
              <span className={styles.paginationDirectionDisabled}>← Mais recentes</span>
            )}
            <div className={styles.paginationPages}>
              {page>1&&pdvFirstHref?<Link prefetch={false} href={pdvFirstHref}>1</Link>:null}
              {page>2?<span aria-hidden="true">…</span>:null}
              <span className={styles.paginationCurrent} aria-current="page">{page}</span>
              {pdvNextHref?<Link prefetch={false} href={pdvNextHref}>{page+1}</Link>:null}
            </div>
            {pdvNextHref ? (
              <Link className={styles.paginationDirection} prefetch={false} href={pdvNextHref}>Próxima página →</Link>
            ) : (
              <span className={styles.paginationDirectionDisabled}>Próxima página →</span>
            )}
          </nav>
        ) : null}

        {numberedNavigation&&(numberedTotal??1)>1 ? (
          <nav className={styles.pagination} aria-label="Paginação dos acontecimentos">
            {page > 1 ? (
              <Link className={styles.paginationDirection} prefetch={false} href={numberedHref(page - 1)}>
                ← Anterior
              </Link>
            ) : (
              <span className={styles.paginationDirectionDisabled}>← Anterior</span>
            )}

            <div className={styles.paginationPages}>
              {numberedWindow.hasPreviousBlock ? (
                <Link
                  prefetch={false} href={numberedHref(numberedWindow.previousBlockPage)}
                  aria-label="Mostrar as cinco páginas anteriores"
                >
                  …
                </Link>
              ) : null}

              {numberedWindow.pages.map((pageNumber: number) => (
                <Link
                  key={pageNumber}
                  prefetch={false} href={numberedHref(pageNumber)}
                  aria-current={pageNumber === page ? "page" : undefined}
                >
                  {pageNumber}
                </Link>
              ))}

              {numberedWindow.hasNextBlock ? (
                <Link
                  prefetch={false} href={numberedHref(numberedWindow.nextBlockPage)}
                  aria-label="Mostrar as próximas cinco páginas"
                >
                  …
                </Link>
              ) : null}
            </div>

            {page < (numberedTotal??1) ? (
              <Link className={styles.paginationDirection} prefetch={false} href={numberedHref(page + 1)}>
                Próxima →
              </Link>
            ) : (
              <span className={styles.paginationDirectionDisabled}>Próxima →</span>
            )}
          </nav>
        ) : null}
        
        </div>
      </section>
    </main>
  );
}
