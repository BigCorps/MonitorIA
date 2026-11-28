import {pushAppForOrigin} from "@/src/avisos/push-config";
import {reportHref} from "./links";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type DailyPushPermit=Readonly<{
  organizationId:string;date:string;origin:string;appId:string;
  subscriptions:readonly string[];idempotencyKey:string;pdv:boolean;protectOnly?:boolean;linkOrigin?:string;
}>;
export type DailyPushResult={state:"accepted";providerId:string}|{state:"rejected"|"unknown"};
/** Pure provider adapter: caller MUST first claim a durable authorized delivery,
 * revalidate membership, device consent and entitlement, and persist its outcome.
 * This function does not reserve credits or access any other notification channel. */
export async function sendDailyReportPush(permit:DailyPushPermit,deps:{
  approved:boolean;keyForApp:(id:string)=>string|undefined;fetch?:typeof fetch;
}):Promise<DailyPushResult>{
 if(!deps.approved)return {state:"rejected"};
 const app=pushAppForOrigin(permit.origin),key=app?deps.keyForApp(app.appId):null;
 if(!app||app.appId!==permit.appId||!key||!uuid.test(permit.idempotencyKey)||
   !permit.subscriptions.length||permit.subscriptions.length>2000||
   !permit.subscriptions.every(s=>uuid.test(s))||new Set(permit.subscriptions).size!==permit.subscriptions.length)return {state:"rejected"};
 let href:string;try{href=reportHref(permit.organizationId,permit.date);}catch{return {state:"rejected"};}
 if(permit.protectOnly&&!permit.linkOrigin)return {state:"rejected"};
 if(permit.linkOrigin&&!/^https:\/\/monitoria-[a-z0-9-]+-ithiels-projects\.vercel\.app$/.test(permit.linkOrigin))return {state:"rejected"};
 const destination=(permit.linkOrigin??app.origin)+href;
 const title=permit.protectOnly?"Seu relatório do Protect está pronto!":permit.pdv?"Seu relatório de vendas está pronto!":"Seu relatório diário está pronto!";
 const body=permit.protectOnly?"Confira os equipamentos, avisos e interrupções de monitoramento registrados ontem.":permit.pdv
  ?"Confira as vendas, análises e possíveis inconsistências registradas ontem nos seus estabelecimentos."
  :"Confira o que aconteceu ontem na sua empresa. Veja os principais acontecimentos e indicadores da sua operação.";
 try{
  const r=await (deps.fetch??fetch)("https://api.onesignal.com/notifications",{
   method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000),
   headers:{Authorization:"Key "+key,"Content-Type":"application/json"},
   body:JSON.stringify({app_id:app.appId,target_channel:"push",include_subscription_ids:[...permit.subscriptions],idempotency_key:permit.idempotencyKey,
    headings:{en:title,pt:title},contents:{en:body,pt:body},web_url:destination,url:destination})
  });
  const raw=await r.text();if(raw.length>16384)return {state:"unknown"};
  const data=JSON.parse(raw) as {id?:unknown;errors?:unknown};
  if(r.ok&&typeof data.id==="string"&&uuid.test(data.id))return {state:"accepted",providerId:data.id};
  if([400,401,403].includes(r.status)&&data.errors&&!data.id)return {state:"rejected"};
  return {state:"unknown"};
 }catch{return {state:"unknown"};}
}
