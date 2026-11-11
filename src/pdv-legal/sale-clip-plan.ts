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
}>):readonly PdvSaleClipPart[]{
 const received=timestamp(sale.receivedAt);
 const reported=timestamp(sale.openedAt);
 if(!Number.isFinite(received))return [];
 const estimated=!Number.isFinite(reported);
 const opened=estimated?received-120_000:reported;
 if(opened>received||received-opened>PDV_SALE_CLIP_MAX_WINDOW_MS-20_000)return [];
 // The source's openedAt can be rounded to a whole minute; retain pre/post-roll.
 const start=opened-10_000,end=received+10_000;
 const parts=Math.ceil((end-start)/PDV_SALE_CLIP_PART_MS);
 if(parts<1||parts>PDV_SALE_CLIP_MAX_PARTS)return [];
 return Array.from({length:parts},(_,partIndex)=>{
  const a=start+partIndex*PDV_SALE_CLIP_PART_MS;
  const b=Math.min(end,a+PDV_SALE_CLIP_PART_MS);
  return {partIndex,partCount:parts,clipStartsAt:new Date(a).toISOString(),
    clipEndsAt:new Date(b).toISOString(),durationSeconds:(b-a)/1000,estimatedStart:estimated};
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
