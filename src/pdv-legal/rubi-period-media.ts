import type {Evidence,Slice} from "./rubi-continuity";
import {rescueWindow,rescueClip,type RescueRow} from "./rubi-rescue-media";

export type PeriodVideo=Readonly<{id:string;url:string;label:string;onDemand:true;angle:"Geral"|"Caixa"}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const time=new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
// Only clips returned by the authorized event and archive readers. Nearby
// photos and padding are not proof of video coverage. Never create a pair.
export function periodContextVideos(focus:Slice,context:readonly Evidence[],rows:readonly RescueRow[]){
 const {a,b}=focus;
 if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||b<=a)return [];
 const clips:Array<{video:PeriodVideo;start:number}>=[];
 const native=new Set<string>(),assets=new Set<string>();
 for(const e of context){
  if(!e.clipId||!uuid.test(e.clipId)||!uuid.test(e.eventId)||assets.has(e.clipId)||
     !["Geral","Caixa"].includes(e.camera)||![e.from,e.to].every(Number.isSafeInteger)||
     e.from>=e.to||e.from>=b||e.to<=a)continue;
  assets.add(e.clipId);
  native.add(e.eventId);
  clips.push({video:{id:e.clipId,url:"/api/storage-assets/"+e.clipId,angle:e.camera,onDemand:true,
   label:"Câmera "+e.camera+" · "+time.format(e.from)+" – "+time.format(e.to)},start:e.from});
 }
 for(const row of rescueWindow(rows,focus)){
  const clip=rescueClip(row);
  if(!clip||native.has(row.eventId))continue;
  clips.push({video:{id:clip.id,url:clip.url,angle:"Caixa",onDemand:true,
   label:clip.label+(row.partial?"":" · "+clip.interval)},start:row.fromMs});
 }
 return clips.sort((x,y)=>x.start-y.start||x.video.id.localeCompare(y.video.id)).map(c=>c.video);
}
