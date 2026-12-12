/**
 * Source of truth for receipt-led camera video. A capture request follows the
 * fiscal sale, not the movement detector; times alone never certify products.
 * Clips are split before reaching the Agent's bounded 200-second FFmpeg path.
 */
export const PDV_SALE_CLIP_PART_MS=180_000;
export const PDV_SALE_CLIP_MAX_WINDOW_MS=20*60_000;
export const PDV_SALE_CLIP_MAX_PARTS=8;
export type PdvSaleClipPart=Readonly<{
  partIndex:number;partCount:number;clipStartsAt:string;clipEndsAt:string;
  durationSeconds:number;estimatedStart:boolean;
}>;
const timestamp=(value:string|null|undefined)=>{
 if(!value||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value))return NaN;
 return Date.parse(value);
};
export function planPdvSaleClipParts(sale:Readonly<{
  openedAt:string|null;receivedAt:string;
}>,options:Readonly<{cloudMinuteWindow?:boolean}>={}):readonly PdvSaleClipPart[]{
 const received=timestamp(sale.receivedAt);
 const reported=timestamp(sale.openedAt);
 if(!Number.isFinite(received))return [];
 const estimated=!Number.isFinite(reported);
 const opened=estimated?received-120_000:reported;
 if(opened>received||received-opened>PDV_SALE_CLIP_MAX_WINDOW_MS-20_000)return [];
 // The source's openedAt can be rounded to a whole minute; retain pre/post-roll.
 const collapsedMinute=options.cloudMinuteWindow===true&&!estimated&&opened===received&&received%60_000===0;
 // Equal minute-rounded fiscal timestamps do not establish a zero-length
 // interaction. Cover the preceding minute and the recorded minute, without
 // changing the fiscal timestamp or treating the estimated start as exact.
 const start=opened-(collapsedMinute?60_000:10_000),end=received+(collapsedMinute?70_000:10_000);
 const parts=Math.ceil((end-start)/PDV_SALE_CLIP_PART_MS);
 if(parts<1||parts>PDV_SALE_CLIP_MAX_PARTS)return [];
 return Array.from({length:parts},(_,partIndex)=>{
  const a=start+partIndex*PDV_SALE_CLIP_PART_MS;
  const b=Math.min(end,a+PDV_SALE_CLIP_PART_MS);
  return {partIndex,partCount:parts,clipStartsAt:new Date(a).toISOString(),
    clipEndsAt:new Date(b).toISOString(),durationSeconds:(b-a)/1000,estimatedStart:estimated||collapsedMinute};
 });
}
export function pdvSaleClipCompleteness(input:Readonly<{
  parts:readonly {partIndex:number;partCount:number;status:string}[];
}>):"ready"|"pending"|"incomplete"{
 const parts=input.parts;if(!parts.length)return "pending";
 const count=parts[0]!.partCount;
 if(count<1||count>PDV_SALE_CLIP_MAX_PARTS||parts.length!==count||
   parts.some(p=>p.partCount!==count||p.partIndex<0||p.partIndex>=count)||
   new Set(parts.map(p=>p.partIndex)).size!==count)return "incomplete";
 if(parts.some(p=>p.status==="unavailable"))return "incomplete";
 return parts.every(p=>p.status==="ready")?"ready":"pending";
}

export const PDV_SALE_CLIP_SOURCE_WINDOW_MS = 35 * 60_000;
export type PdvClipBinding = Readonly<{cameraId:string;zoneId:string;branchCode:string;terminalId:string;agentId:string;cloudMinuteWindow?:boolean}>;
export type PdvClipSale = Readonly<{branch_code:string;terminal_id:string;sale_id:string;opened_at:string|null;received_at:string;registered_units?:number|string|null;cancelled_units?:number|string|null}>;

/** Shared by the Agent poll and server reconciliation. Never fabricate a
 * capture, transfer an existing claim, or resolve an ambiguous binding. */
export function buildPdvSaleClipRows(organizationId:string,sales:readonly PdvClipSale[],
 bindings:readonly PdvClipBinding[],now:number){
 const rows=[];
 for(const sale of sales){
  const matches=bindings.filter(a=>a.branchCode===sale.branch_code &&
    a.terminalId===String(sale.terminal_id).toUpperCase());
  if(matches.length!==1)continue;
  const binding=matches[0]!;
  const received=timestamp(sale.received_at);
  // Pilot only the observed failure class: explicit full cancellations.
  // Avoid a wider attribution window when another receipt of this terminal
  // already intersects it. Do not apply this to normal paid sales.
  const cancelled=sale.registered_units!==null&&sale.registered_units!==undefined&&Number(sale.registered_units)===0&&Number(sale.cancelled_units)>0;
  const competing=sales.some(other=>{
   if(other.sale_id===sale.sale_id||other.branch_code!==sale.branch_code||String(other.terminal_id).toUpperCase()!==String(sale.terminal_id).toUpperCase())return false;
   const end=timestamp(other.received_at),start=timestamp(other.opened_at);
   return !Number.isFinite(end)||(end>=received-60_000&&(!Number.isFinite(start)||start<=received+70_000));
  });
  const cloudMinuteWindow=binding.cloudMinuteWindow===true&&cancelled&&!competing;
  for(const part of planPdvSaleClipParts({openedAt:sale.opened_at,receivedAt:sale.received_at},{cloudMinuteWindow})){
   if(Date.parse(part.clipEndsAt)>now-1000)continue;
   const expired=Date.parse(part.clipStartsAt)<now-PDV_SALE_CLIP_SOURCE_WINDOW_MS;
   rows.push({
    organization_id:organizationId,branch_code:sale.branch_code,terminal_id:sale.terminal_id,
    sale_id:sale.sale_id,camera_id:binding.cameraId,zone_id:binding.zoneId,agent_id:binding.agentId,
    part_index:part.partIndex,part_count:part.partCount,requested_start_at:part.clipStartsAt,
    requested_end_at:part.clipEndsAt,estimated_start:part.estimatedStart,
    status:expired?"unavailable":"pending",error_code:expired?"source_expired_before_request":null,
    expires_at:new Date(Date.parse(sale.received_at)+7*86400_000).toISOString(),
   });
  }
 }
 return rows;
}
