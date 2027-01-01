import type {PdvMonitoringSale} from "./monitoring-sales";
import type {RubiBindings} from "./rubi-visit-authority";
import {rubiFiscalAnchor} from "./rubi-panel-association";
import {rescueDay,rescueEnd,rescueTTL} from "./rubi-rescue";
import {rescueClip,type RescueRow} from "./rubi-rescue-media";
import {oniiContextWindow,selectOniiContextClips} from "../pdv/onii-context-window";
import {formatMonitoringDateTime} from "../lib/monitoring-display";
import {oniiLocalDay} from "../pdv/onii-daily-archive";

type Interval=Readonly<{startedAt:string;endedAt:string}>;
type Fact=Readonly<{sale_id:string;review_channel:string|null;status:string|null;at:string|null}>;
type Link=Readonly<{moduleId:string;terminalId:string;cameraId:string;dailyFile:boolean}>;
type Context=Readonly<{id:string;url:string;label:string;onDemand:true}>;
const inDay=(sale:PdvMonitoringSale)=>{
 const at=Date.parse(sale.receivedAt);
 return sale.localReceipt?.provider==="onii"&&at>=rescueDay&&at<rescueEnd&&
  sale.hasPaymentRecord===true&&sale.isReversed===false&&!sale.hasItemCancellation&&
  sale.cancelledUnits===0&&sale.cameraTerminalCount===1;
};

// The detail projection defaults cameraTerminalCount to 1. Check the live
// terminal list too, and never infer the channel from a payment method.
export function rubiCheckoutContextAllowed(org:string,sale:PdvMonitoringSale,b:RubiBindings,
 checkout:string,links:readonly Link[],facts:readonly Fact[]){
 const anchor=rubiFiscalAnchor(org,sale,b,checkout);
 if(!anchor||!inDay(sale)||links.length!==1)return false;
 const link=links[0];
 if(!link.dailyFile||link.moduleId!==b.moduleId||link.terminalId!==b.terminalId||link.cameraId!==checkout)return false;
 const matching=facts.filter(f=>f.sale_id===sale.localReceipt?.saleId);
 return matching.length===1&&matching[0].review_channel==="tef"&&matching[0].status==="Sucesso"&&
  Date.parse(matching[0].at??"")===anchor.atMs;
}

// Use the same bounds and exclusions as the existing Onii context. Rank
// requests, not fragments, so a split request keeps both pieces together.
export function selectRubiSaleContext(receivedAt:string,rows:readonly RescueRow[],covered:readonly Interval[]):Context[]{
 const window=oniiContextWindow(receivedAt);
 if(!window||Date.parse(receivedAt)<rescueDay||Date.parse(receivedAt)>=rescueEnd)return [];
 const a=Date.parse(window.start),b=Date.parse(window.end);
 const groups=new Map<string,RescueRow[]>();
 for(const row of rows){
  if(row.fromMs<rescueDay||row.toMs>rescueEnd||row.fromMs>=b||row.toMs<=a||!rescueClip(row))continue;
  const group=groups.get(row.eventId)??[];
  group.push(row);
  groups.set(row.eventId,group);
 }
 const candidates=Array.from(groups,([assetId,group])=>{
  const {fromMs,toMs}=group[0];
  return {assetId,startedAt:new Date(fromMs).toISOString(),endedAt:new Date(toMs).toISOString()};
 });
 const selected=selectOniiContextClips(candidates,{startedAt:window.start,endedAt:window.end},covered);
 return selected.flatMap(({assetId})=>{
  const group=groups.get(assetId)!.sort((x,y)=>x.index-y.index);
  const first=group[0];
  if(first.total!==group.length||group.some((x,i)=>x.index!==i+1||x.total!==first.total||
    x.partial!==first.partial||x.fromMs!==first.fromMs||x.toMs!==first.toMs))return [];
  return group.map(row=>{
   const {id,url}=rescueClip(row)!;
   const interval=formatMonitoringDateTime(new Date(row.fromMs))+" a "+formatMonitoringDateTime(new Date(row.toMs));
   const part=row.partial?" · parcial"+(row.total>1?" "+row.index+"/"+row.total:""):"";
   return {id,url,label:"Contexto do caixa · "+interval+part,onDemand:true as const};
  });
 });
}

/** Authenticated Onii detail only. Never feeds a fiscal status, quantity,
 * receipt link, thumbnail, clip request or download. */
export async function loadRubiSaleRescues(org:string,sales:readonly PdvMonitoringSale[],covered:ReadonlyMap<string,readonly Interval[]>){
 const empty=new Map<string,Context[]>();
 const now=Date.now();
 if(!sales.some(inDay)||sales.length>50||now<rescueEnd||now>=rescueEnd+rescueTTL)return empty;
 try{
  const {rubiDailyScope}=await import("./rubi-daily-review-service");
  const c=rubiDailyScope(org);
  if(!c?.preview)return empty;
  const b=c.config.bindings,checkout=c.config.scope[1].camera;
  const candidates=sales.filter(s=>inDay(s)&&rubiFiscalAnchor(org,s,b,checkout));
  if(!candidates.length||new Set(candidates.map(s=>s.key)).size!==candidates.length)return empty;
  const [{createAdminClient},{loadLocalPdvBindings}]=await Promise.all([
   import("@/src/lib/supabase/admin"),import("@/src/lib/pdv-module-sales-data"),
  ]);
  const [links,result]=await Promise.all([
   loadLocalPdvBindings({organizationId:org,cameraIds:[checkout]}),
   createAdminClient().from("onii_daily_facts").select("sale_id,review_channel,status:fact->>status,at:fact->>sourceTransactionAt")
    .eq("module_id",b.moduleId).eq("local_date",oniiLocalDay(rescueDay))
    .in("sale_id",candidates.map(s=>s.localReceipt!.saleId)).limit(candidates.length+1).abortSignal(AbortSignal.timeout(4000)),
  ]);
  if(result.error||!result.data||result.data.length>candidates.length)return empty;
  const facts=result.data;
  const eligible=candidates.filter(s=>rubiCheckoutContextAllowed(org,s,b,checkout,links,facts));
  if(!eligible.length)return empty;
  const {loadScopedRescues}=await import("./rubi-rescue-service");
  const window=eligible.length===1?oniiContextWindow(eligible[0].receivedAt):null;
  const rows=await loadScopedRescues(org,window?{a:Date.parse(window.start),b:Date.parse(window.end)}:undefined);
  const found=new Map<string,Context[]>();
  for(const sale of eligible){
   const clips=selectRubiSaleContext(sale.receivedAt,rows,covered.get(sale.key)??[]);
   if(clips.length)found.set(sale.key,clips);
  }
  return found;
 }catch{return empty;}
}
