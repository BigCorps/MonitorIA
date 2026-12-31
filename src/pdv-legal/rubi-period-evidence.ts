import type {DailyFact,DailyWindow} from "./rubi-daily-review";
import type {StationObservation} from "./rubi-station-evidence";

type EventWindow=Readonly<{id:string;startedAt:string;endedAt:string}>;
type ContextLine=Readonly<{atMs:number;channel:"Aplicativo"|"Caixa"|"Canal não informado";
 status:"Venda registrada"|"Transação cancelada"|"Transação pendente"}>;

// Deliberately separate contextual display from dailyCandidates. A purchase
// through the app may happen well before or after collection. No time-only
// candidate or station metadata may be passed as a link to reviewOniiVisits.
export function periodReportContext(detail:EventWindow|undefined,rows:readonly DailyWindow[],
 facts:readonly DailyFact[],complete:boolean,day:{from:string;to:string}):readonly ContextLine[]|null{
 if(!detail||!complete)return null;
 const row=rows.find(w=>w.id===detail.id);
 const start=Date.parse(detail.startedAt),end=Date.parse(detail.endedAt);
 const from=Date.parse(day.from),to=Date.parse(day.to);
 if(!row||!(from<=start&&start<end&&end<to)||start!==Date.parse(row.started_at)||end!==Date.parse(row.ended_at))return null;
 const result:ContextLine[]=[],ids=new Set<string>();
 for(const f of facts){
  const atMs=Date.parse(f.at);
  if(!f.id||ids.has(f.id)||!(from<=atMs&&atMs<to))return null;
  ids.add(f.id);
  if(atMs<start||atMs>end)continue;
  const status=f.status==="Sucesso"?"Venda registrada":f.status==="Cancelada"?"Transação cancelada":f.status==="Pendente"?"Transação pendente":null;
  if(!status)return null;
  const channel=f.channel==="tef"?"Caixa":f.channel==="ecommerce"?"Aplicativo":"Canal não informado";
  result.push({atMs,status,channel});
 }
 return result.sort((a,b)=>a.atMs-b.atMs);
}

// This review aid is limited to the detector clock on the general camera.
// Never seek the second angle through these times without a calibrated clock.
export function periodStationWindows(session:EventWindow & {chapters:readonly {eventId:string}[]},observations:readonly StationObservation[]){
 const start=Date.parse(session.startedAt),end=Date.parse(session.endedAt);
 const events=new Set(session.chapters.map(c=>c.eventId));
 if(events.size!==session.chapters.length)return [];
 const seen=new Set<string>();
 const result:{eventId:string;kind:"door"|"merchandise"|"remove"|"return";fromMs:number;lastMs:number}[]=[];
 for(const o of observations){
  if(!events.has(o.eventId)||seen.has(o.eventId))continue;
  const a=Date.parse(o.startedAt),b=Date.parse(o.endedAt);
  if(!(start<=a&&a<=b&&b<=end))continue;
  seen.add(o.eventId);
  const add=(kind:"door"|"merchandise"|"remove"|"return",{fromMs,toMs}:{fromMs:number;toMs:number})=>{
   if(Number.isSafeInteger(fromMs)&&Number.isSafeInteger(toMs)&&a<=fromMs&&fromMs<toMs&&toMs-1<=b)
    result.push({eventId:o.eventId,kind,fromMs,lastMs:toMs-1});
  };
  if(o.stationWindow)add(o.stationWindow.kind??"merchandise",o.stationWindow);
  for(const w of o.doorWindows??[])add("door",w);
 }
 return result.sort((a,b)=>a.fromMs-b.fromMs);
}
