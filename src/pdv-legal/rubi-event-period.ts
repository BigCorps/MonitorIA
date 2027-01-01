import {periodPart,periodPartCount,type PeriodReviewAnchor} from "./rubi-period-review";
import type {VisibleEvent} from "./rubi-rescue-media";

const first=Date.parse("2026-12-30T00:00:00-03:00");
const week=7*86400000;
const id=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export type Angle="Geral"|"Caixa";
export function eventAngle(event:VisibleEvent,site:string,general:string,checkout:string,now:number):Angle|null{
 const start=Date.parse(event.startedAt),end=Date.parse(event.endedAt??"");
 if(!id.test(event.id)||event.siteId!==site||!site||!general||!checkout||general===checkout||
    !(start>=first&&end>start&&end<=now&&start+week>now))return null;
 return event.cameraId===general?"Geral":event.cameraId===checkout?"Caixa":null;
}

// The whole event must fall inside one canonical part. Never approximate a
// boundary from the displayed rounded clock or silently pick another part.
export function eventPart(parent:PeriodReviewAnchor,event:VisibleEvent){
 const a=Date.parse(event.startedAt),b=Date.parse(event.endedAt??"");
 if(!(a>=parent.fromMs&&b<=parent.toMs&&a<b))return null;
 const n=periodPartCount(parent);
 if(n<1||n>450)return null;
 for(let i=0;i<n;i++){
  const p=periodPart(parent,n===1?undefined:i);
  if(p&&a>=p.fromMs&&b<=p.toMs)return {number:i+1,from:p.fromMs,to:p.toMs,
    start:(a-p.fromMs)/1000,end:(b-p.fromMs)/1000};
 }
 return null;
}
type Part=NonNullable<ReturnType<typeof eventPart>>;
type Pair={generalPath:string;checkoutPath:string;startMs:number;endMs:number};
export function eventVideo(idSession:string,angle:Angle,part:Part,panel:Pair){
 if(!id.test(idSession)||panel.startMs!==part.from||panel.endMs!==part.to||
    !(part.start>=0&&part.end>part.start&&part.end*1000<=part.to-part.from+0.001))return null;
 const root="/api/pdv/rubi-session/"+idSession+"/";
 const path=angle==="Geral"?panel.generalPath:panel.checkoutPath;
 if(!path.startsWith(root))return null;
 const match=/^(?:([1-9][0-9]{0,2})-)?([a-f0-9]{64})\/(ordinary|onii)$/.exec(path.slice(root.length));
 if(!match||Number(match[1]??0)!==part.number-1||match[3]!== (angle==="Geral"?"ordinary":"onii"))return null;
 // Navigation aid only, never an authorization boundary. The original
 // session route reauthorizes the entire part on each byte range.
 return {id:"period-"+idSession+"-"+part.number, url:path+"#t="+part.start+","+part.end,
   label:"Câmera "+angle+" · Trecho do período",interval:"",bounds:{start:part.start,end:part.end}};
}
