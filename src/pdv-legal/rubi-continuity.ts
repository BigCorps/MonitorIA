import type {DailyWindow,DailyFact,DailyCandidateScope} from "./rubi-daily-review";

// For context in the review UI only. Never extend a fiscal interval or a session.
export const marginMs=60_000;
const first=Date.parse("2026-12-30T00:00:00-03:00");
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export type Interruption={at:string;before?:string;after?:string};
export function outsideCheckout(rows:readonly DailyWindow[],facts:readonly DailyFact[],complete:boolean,scope:DailyCandidateScope){
 const from=Date.parse(scope.from),to=Date.parse(scope.to),allowed=scope.cancellationFromMs;
 if(!complete||allowed==null||!Number.isSafeInteger(allowed)||from<first||to-from!==86_400_000||from%86_400_000!==10_800_000||
    !facts.every(f=>f.id&&Date.parse(f.at)>=from&&Date.parse(f.at)<to&&["Sucesso","Pendente","Cancelada"].includes(f.status))||
    new Set(facts.map(f=>f.id)).size!==facts.length)return [];
 const bounds=[...rows,...scope.competitors].map(r=>({id:r.id,start:Date.parse(r.started_at),end:Date.parse(r.ended_at)}));
 if(bounds.some(r=>!uuid.test(r.id)||!(r.end>r.start)))return [];
 const visible=bounds.slice(0,rows.length).filter(w=>w.start>=from&&w.end<to);
 const result:Interruption[]=[];
 for(const f of facts){
  const time=Date.parse(f.at);
  if(f.channel!=="tef"||f.status!=="Sucesso"||time<allowed||bounds.some(w=>w.start<=time&&time<=w.end))continue;
  // A link is a navigation aid only. Never choose between equal neighbours.
  const nearest=(delta:(w:typeof visible[number])=>number)=>{
   const hits=visible.map(w=>({id:w.id,ms:delta(w)})).filter(h=>h.ms>0&&h.ms<=marginMs).sort((a,b)=>a.ms-b.ms);
   return hits.length&&hits[0].ms!==hits[1]?.ms?hits[0].id:undefined;
  };
  result.push({at:f.at,before:nearest(w=>time-w.end),after:nearest(w=>w.start-time)});
 }
 return result.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
}

export type Slice=Readonly<{a:number;b:number}>;
export type Evidence=Readonly<{eventId:string;camera:"Geral"|"Caixa";from:number;to:number;clipId?:string;imageId?:string}>;
export type ContextScope={org:string;site:string;general:string;checkout:string};
type Base={organization_id:string;camera_id:string;event_id:string};
export type Moment={organization_id:string;site_id:string;camera_id:string;id:string;started_at:string;ended_at:string|null;expires_at:string;deleted_at:string|null};
export type Asset=Base & {id:string;status:string;kind:string;captured_at:string|null;mime_type:string;byte_size:number;expires_at:string;deleted_at:string|null};
export type Clip=Base & {storage_asset_id:string;status:string;clip_starts_at:string;clip_ends_at:string};

export function reviewSlice(day:string,from:number,to:number,now=Date.now()):Slice|null{
 const start=Date.parse(day+"T00:00:00-03:00"),end=start+86_400_000;
 if(![start,from,to,now].every(Number.isSafeInteger)||new Date(start-10_800_000).toISOString().slice(0,10)!==day||start<first||from<start||to>=end||to<from||to>now||to-from>480_000)return null;
 const a=Math.max(start,from-marginMs),b=Math.min(end-1,to+marginMs,now);
 return {a,b};
}
export function collectContext(scope:ContextScope,range:Slice,events:readonly Moment[],assets:readonly Asset[],clips:readonly Clip[],now:number){
 const {general,checkout,site,org}=scope;
 if(general===checkout||![site,org,general,checkout].every(v=>uuid.test(v))||!Number.isFinite(now)||
    !(range.a>=first&&range.a<=range.b&&range.b<=now))return [];
 const midnight=Math.floor((range.a-10_800_000)/86_400_000)*86_400_000+10_800_000;
 const next=midnight+86_400_000;
 if(range.b>=next)return [];
 const result:Evidence[]=[],seen=new Set<string>();
 const fresh=(x:{expires_at:string;deleted_at:string|null})=>!x.deleted_at&&Date.parse(x.expires_at)>now;
 for(const m of events){
  const from=Date.parse(m.started_at),to=Date.parse(m.ended_at??"");
  if(m.organization_id!==org||m.site_id!==site||![general,checkout].includes(m.camera_id)||
     !uuid.test(m.id)||!fresh(m)||!(from>=midnight&&to<next&&from<=range.b+5000&&to>=range.a-5000&&to>=from&&to<=now)||seen.has(m.id))continue;
  seen.add(m.id);
  const linked=(x:Base)=>x.event_id===m.id&&x.camera_id===m.camera_id&&x.organization_id===org;
  const available=assets.filter(s=>linked(s)&&s.status==="ready"&&s.byte_size>0&&fresh(s)&&uuid.test(s.id));
  const same=(at:number)=>from<=at&&at<=to&&range.a<=at&&at<=range.b;
  const photos=available.filter(s=>["analysis_frame","event_keyframe"].includes(s.kind)&&s.mime_type==="image/jpeg"&&same(Date.parse(s.captured_at??"")))
   .sort((a,b)=>Date.parse(a.captured_at!)-Date.parse(b.captured_at!));
  const video=clips.filter(c=>linked(c)&&c.status==="ready"&&available.some(s=>s.kind==="preserved_clip"&&s.mime_type==="video/mp4"&&s.id===c.storage_asset_id))
   .filter(c=>{const a=Date.parse(c.clip_starts_at),b=Date.parse(c.clip_ends_at);
    return a>=midnight&&b<next&&b<=now&&a<b&&a<=to&&b>=from&&a<=range.b&&b>=range.a;});
  const clip=video.length===1?video[0]:null;
  if(!clip&&!photos.length)continue;
  result.push({eventId:m.id,camera:m.camera_id===general?"Geral":"Caixa",
   from:Date.parse(clip?.clip_starts_at??photos[0].captured_at!),to:Date.parse(clip?.clip_ends_at??photos.at(-1)!.captured_at!),
   clipId:clip?.storage_asset_id,imageId:photos[0]?.id});
 }
 return result.sort((a,b)=>a.from-b.from||a.eventId.localeCompare(b.eventId));
}
