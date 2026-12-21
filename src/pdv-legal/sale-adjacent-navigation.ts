import type {PdvMonitoringSale,PdvSalesCursor} from "./monitoring-sales";
import {loadPdvMonitoringSales} from "./monitoring-sales";
import {loadModuleSalesPage} from "@/src/lib/pdv-module-sales-data";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import {matchesPresentation,type PresentationFilter} from "./presentation-review-page";
import {loadPdvSaleVisualEvidence} from "./sale-visual-evidence";

const DAY_MS=86_400_000;
const MAX_WINDOW_MS=31*DAY_MS;

function compareChronological(a:Pick<PdvMonitoringSale,"key"|"receivedAt">,
  b:Pick<PdvMonitoringSale,"key"|"receivedAt">){
  return Date.parse(a.receivedAt)-Date.parse(b.receivedAt)||
    a.key.localeCompare(b.key);
}

/**
 * Cursor-like, authorized fiscal navigation within the SAME camera.
 * The loader rechecks organization membership, camera entitlement, terminal
 * authorization, visibility floor and the live integration gate on every page.
 * The navigation never scans another organization's sales or bypasses the
 * Dreams Food no-history-before-noon visibility cutoff.
 */
export function selectAdjacentPdvSales(
  current:PdvMonitoringSale,
  older:readonly PdvMonitoringSale[],
  newer:readonly PdvMonitoringSale[],
){
  const sameCamera=(candidate:PdvMonitoringSale)=>candidate.cameraId===current.cameraId;
  const previous=older.filter(candidate=>sameCamera(candidate)&&
    compareChronological(candidate,current)<0)
    .sort((a,b)=>compareChronological(b,a))[0]??null;
  const next=newer.filter(candidate=>sameCamera(candidate)&&
    compareChronological(candidate,current)>0)
    .sort(compareChronological)[0]??null;
  return {previous,next};
}

export async function loadAdjacentPdvSales(input:{
  organizationId:string;current:PdvMonitoringSale;
}){
  const {organizationId,current}=input;
  const at=Date.parse(current.receivedAt);
  const now=Date.now();
  if(current.localReceipt){
    if(!Number.isFinite(at))return {previous:null,next:null};
    const scope={organizationId,cameraIds:[current.cameraId],
      from:new Date(at-MAX_WINDOW_MS+1).toISOString(),
      to:new Date(Math.min(now+60_000,at+MAX_WINDOW_MS)).toISOString(),
      terminal:"",fiscal:"all" as const,limit:1,
      cursor:{receivedAt:new Date(at).toISOString(),key:current.key}};
    const [past,future]=await Promise.all([
      loadModuleSalesPage({...scope,direction:"older"}),
      loadModuleSalesPage({...scope,direction:"newer"}),
    ]);
    const project=(s:NonNullable<typeof past>["sales"][number]|undefined)=>
      s&&s.cameraId===current.cameraId?localMonitoringSale(s,current.cameraName,current.cameraTerminalCount):null;
    return {previous:project(past?.sales[0]),next:project(future?.sales[0])};
  }
  const older=loadPdvMonitoringSales({
    organizationId,historicalEvidence:true,selectedCameraIds:[current.cameraId],
    fromIso:new Date(at-MAX_WINDOW_MS+1).toISOString(),
    toIso:new Date(at+1).toISOString(),
    sortDirection:"descending",
  });
  const futureTo=Math.min(now+60_000,at+MAX_WINDOW_MS);
  const newer=futureTo>at?loadPdvMonitoringSales({
    organizationId,historicalEvidence:true,selectedCameraIds:[current.cameraId],
    fromIso:new Date(at).toISOString(),
    toIso:new Date(futureTo).toISOString(),
    sortDirection:"ascending",
  }):Promise.resolve({connected:false,sales:[]});
  const [past,future]=await Promise.all([older,newer]);
  return selectAdjacentPdvSales(current,past.sales,future.sales);
}

export function pdvSaleDetailHref(sale:Pick<PdvMonitoringSale,"key"|"receivedAt">,context?:URLSearchParams){
 const params=new URLSearchParams(context);params.set("key",sale.key);params.set("at",sale.receivedAt);
 return "/dashboard/events/pdv-sale?"+params.toString();
}

// Walk the same authorized fiscal pages as the timeline. Stop at the first
// match in each direction; a bounded scan must never jump outside the filter.
export async function loadFilteredAdjacentPdvSales(input:{
 organizationId:string;current:PdvMonitoringSale;window:{from:string;to:string};
 cameras:readonly {id:string;name:string}[];context:URLSearchParams;
}){
 const {organizationId,current,window,cameras,context}=input;
 const none={previous:null,next:null};
 const cameraIds=cameras.map(c=>c.id);
 if(!cameraIds.includes(current.cameraId)||!cameraIds.length||Date.parse(window.to)-Date.parse(window.from)>31*DAY_MS)return none;
 const fiscalParam=context.get("pdv_fiscal"),fiscal=fiscalParam==="cancelled"||fiscalParam==="reversed"||fiscalParam==="regular"?fiscalParam:"all";
 const terminal=context.get("pdv_terminal")??"",filter=context.get("pdv_review");
 const review=filter&&["difference","review","estimate_review","apparently_ok","missing"].includes(filter)?filter as PresentationFilter:null;
 let cursor:PdvSalesCursor|null=null,previous:PdvMonitoringSale|null=null,next:PdvMonitoringSale|null=null;
 const seen=new Set<string>(),now=Date.now();
 // Descending keyset matches the list; before crossing the anchor keep only
 // the nearest newer matching sale. If the cap is reached, do not guess.
 for(let page=0;page<12;page++){
  let sales:readonly PdvMonitoringSale[],tail:PdvSalesCursor|null;
  if(current.localReceipt){
   const p=await loadModuleSalesPage({organizationId,cameraIds,from:window.from,to:window.to,terminal,fiscal,limit:100,cursor});
   if(!p)return none;
   sales=p.sales.flatMap(s=>{const c=cameras.find(x=>x.id===s.cameraId);const v=c&&localMonitoringSale(s,c.name);return v?[v]:[];});
   if(sales.length!==p.sales.length)return none;
   tail=p.nextCursor;
  }else{
   const p=await loadPdvMonitoringSales({organizationId,historicalEvidence:true,selectedCameraIds:cameraIds,fromIso:window.from,toIso:window.to,terminalFilter:terminal,fiscalFilter:fiscal,timelinePage:true,timelinePrefixLimit:100,cursor});
   if(!p.connected||p.reviewScope==="recent_only")return none;
   sales=p.sales;tail=p.nextCursor??null;
  }
  const visual=review?await loadPdvSaleVisualEvidence({organizationId,sales,summaryOnly:true}):null;
  for(const sale of sales){
   if(seen.has(sale.key))return none;seen.add(sale.key);
   const cmp=compareChronological(sale,current);
   if(cmp===0)continue;
   if(review&&!matchesPresentation(sale,visual?.get(sale.key),review,now))continue;
   if(cmp>0){next=sale;continue;}
   previous=sale;return {previous,next};
  }
  if(!tail)return {previous,next};
  if(tail.key===cursor?.key&&tail.receivedAt===cursor?.receivedAt)return none;
  cursor=tail;
 }
 return none;
}

