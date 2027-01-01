/** Only public playback descriptors flow to the existing players. An overlap
 * is context from another camera, never a link to a person or receipt. */
export type RescueRow=Readonly<{eventId:string;index:number;fromMs:number;toMs:number;partial:boolean;total:number}>;
const dayStart=Date.parse("2026-12-31T00:00:00-03:00");
const dayEnd=dayStart+86400000;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const time=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});

export function rescueClip({eventId,index,fromMs,toMs,partial,total}:RescueRow){
 if(!uuid.test(eventId)||!Number.isSafeInteger(index)||index<1||index>total||
    typeof partial!=="boolean"||!(total===1||total===2&&partial)||
    !Number.isSafeInteger(fromMs)||!Number.isSafeInteger(toMs)||
    fromMs<dayStart||fromMs>=toMs||toMs>dayEnd)return null;
 const interval=time.format(fromMs)+" – "+time.format(toMs);
 const label="Câmera Caixa"+(partial?" · Trecho parcial":"")+(total>1?" "+index+" de "+total:"");
 return {id:eventId+"-"+index,url:`/api/pdv/rubi-rescue/${eventId}/${index}`,label,interval};
}

export function rescueWindow(rows:readonly RescueRow[],{a,b}:{a:number;b:number}){
 if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a>=b||a<dayStart||a>=dayEnd)return [];
 const seen=new Set<string>();
 return rows.filter(r=>{
  if(!(r.fromMs<b&&r.toMs>a))return false;
  const clip=rescueClip(r);
  if(!clip||seen.has(clip.id))return false;
  seen.add(clip.id);
  return true;
 });
}

export type VisibleEvent=Readonly<{id:string;siteId:string;cameraId:string;startedAt:string;endedAt:string|null}>;
export type CameraScope=Readonly<{site:string;general:string;checkout:string}>;
export function inScope(e:VisibleEvent,c:CameraScope){
 const at=Date.parse(e.startedAt);
 return uuid.test(e.id)&&!!c.site&&e.siteId===c.site&&!!c.checkout&&!!c.general&&c.general!==c.checkout&&
  (e.cameraId===c.checkout||e.cameraId===c.general)&&at>=dayStart&&at<dayEnd;
}

export function matchEventRescues(events:readonly VisibleEvent[],c:CameraScope,rows:readonly RescueRow[]){
 const result=new Map<string,RescueRow[]>();
 for(const e of events){
  if(!inScope(e,c))continue;
  const matched=e.cameraId===c.checkout
   ?rows.filter(r=>r.eventId===e.id&&rescueClip(r))
   :e.endedAt?rescueWindow(rows,{a:Date.parse(e.startedAt),b:Date.parse(e.endedAt)}).filter(r=>r.eventId!==e.id):[];
  if(matched.length)result.set(e.id,matched);
 }
 return result;
}
