import {createHash} from "node:crypto";
export const rescueDay=Date.parse("2026-12-31T00:00:00-03:00");
export const rescueEnd=rescueDay+86400000;
export const rescueTTL=7*86400000;
export const rescueId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type Obj={name:string;size:number;etag:string};
export type Window={eventId:string;fromMs:number;toMs:number;expires:number};
export type RescueMatch={info:{eventId:string;fromMs:number;toMs:number;partial:boolean;total:number;index:number};object:Obj;until:number};
const clock=(ms:number)=>new Date(ms-10800000).toISOString().slice(11,19).replaceAll(":","");
export function matchRescues(scope:string,requests:readonly Window[],objects:readonly Obj[],approved:(s:string)=>boolean,now:number){
 const result:RescueMatch[]=[];
 if(!/^[a-f0-9]{64}$/.test(scope)||objects.length>125||!Number.isSafeInteger(now)||now<rescueEnd||now>=rescueEnd+rescueTTL)return result;
 const byTime=new Map<string,Obj[]>();
 for(const o of objects){
  const name=/^(?:PARCIAL-[12]-)?CAIXA-(\d{6}-\d{6})-\d{3}-[a-f0-9]{64}\.mp4$/.exec(o.name);
  if(!name||!Number.isSafeInteger(o.size)||o.size<=0||o.size>21*1024*1024)continue;
  const candidates=byTime.get(name[1])??[];
  candidates.push(o);byTime.set(name[1],candidates);
 }
 const seen=new Set<string>();
 for(const {eventId,fromMs,toMs,expires} of requests){
  if(!rescueId.test(eventId)||![fromMs,toMs,expires].every(Number.isSafeInteger)||
     fromMs<rescueDay||toMs>rescueEnd||fromMs>=toMs||expires<=now||fromMs+rescueTTL<=now)continue;
  const hits=byTime.get(clock(fromMs)+"-"+clock(toMs))??[];
  if(!hits.length||hits.length>2)continue;
  const sorted=[...hits].sort((x,y)=>x.name.localeCompare(y.name));
  const partial=sorted[0].name.startsWith("PARCIAL-");
  if(!partial&&hits.length!==1||partial&&sorted.some((o,i)=>!o.name.startsWith("PARCIAL-"+(i+1)+"-")))continue;
  if(sorted.some(o=>!approved(createHash("sha256").update(JSON.stringify([scope,eventId,fromMs,toMs,o.name.slice(0,-68),o.size])).digest("hex"))))continue;
  if(seen.has(eventId))return [];
  seen.add(eventId);
  sorted.forEach((object,i)=>result.push({info:{eventId,fromMs,toMs,partial,total:hits.length,index:i+1},object,until:Math.min(expires,fromMs+rescueTTL)}));
 }
 return result.sort((x,y)=>x.info.fromMs-y.info.fromMs||x.info.index-y.info.index);
}
