import {reportLocalDay,previousReportDay} from "./aggregate";

export function isReportDate(value:string):boolean {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+"T00:00:00.000Z");
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function reportHref(organizationId:string,date:string){
  if(!uuid.test(organizationId)||!isReportDate(date))throw Error("Invalid report link");
  return "/dashboard/avisos/relatorios?"+new URLSearchParams({org:organizationId,date});
}
export function reportActionLinks(date:string,scope:{siteId?:string;cameraId?:string;terminal?:string}={}){
  if(!isReportDate(date))throw Error("Invalid report date");
  const events=new URLSearchParams({range:"custom",from:date,to:date});
  const search=new URLSearchParams({reportDate:date});
  if(scope.siteId&&uuid.test(scope.siteId)){events.set("site",scope.siteId);search.set("site",scope.siteId);}
  if(scope.cameraId&&uuid.test(scope.cameraId)){events.set("camera",scope.cameraId);search.set("camera",scope.cameraId);}
  if(scope.terminal&&scope.terminal.length<=100){events.set("pdv_terminal",scope.terminal);}
  return {events:"/dashboard/events?"+events,search:"/dashboard/search?"+search};
}
export function dueReportDate(input:{now:string;timezone:string;sendAt:string}):string|null{
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.sendAt))return null;
  if(!Number.isFinite(Date.parse(input.now)))return null;
  try{
    const now=new Date(input.now);
    const parts=new Intl.DateTimeFormat("en-GB",{timeZone:input.timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
    const hh=parts.find(p=>p.type==="hour")?.value;
    const mm=parts.find(p=>p.type==="minute")?.value;
    if(!hh||!mm||hh+":"+mm<input.sendAt)return null;
    const previous=previousReportDay(input.now,input.timezone);
    return previous<reportLocalDay(input.now,input.timezone)?previous:null;
  }catch{return null;}
}
export const conventionalReportQuestions=[
  "Quais foram os principais acontecimentos deste dia?",
  "O que aconteceu após o fechamento?",
  "Qual foi o horário de maior movimentação?",
  "Houve acontecimentos fora da rotina?",
  "Quais câmeras apresentaram indisponibilidade?",
  "Faça um resumo da operação deste dia."
] as const;
export const pdvReportQuestions=[
  "Quais foram as possíveis inconsistências deste dia?",
  "Quais vendas ficaram sem análise?",
  "Quais vendas foram canceladas?",
  "Qual estabelecimento apresentou mais inconsistências?",
  "Qual foi o horário de maior movimentação de vendas?",
  "Faça um resumo das vendas e dos pontos de atenção."
] as const;
