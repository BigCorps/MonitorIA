import Link from "next/link";
import {requireInternalOperator} from "@/src/lib/internal-operator";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {marketingIntegrationStatus} from "@/src/lib/marketing-conversion-sync";
export const dynamic="force-dynamic";
export const metadata={title:"Mensuração e CRM | MonitorIA"};
export default async function MarketingSyncAdmin(){
 await requireInternalOperator();
 const status=marketingIntegrationStatus();
 let entries:{event_name:string;crm_status:string;meta_status:string;occurred_at:string}[]=[];
 let unavailable=false;
 try{
  const {data,error}=await createAdminClient().from("marketing_conversion_outbox")
   .select("event_name,crm_status,meta_status,occurred_at").order("created_at",{ascending:false}).limit(150);
  if(error)unavailable=true;else entries=data||[];
 }catch{unavailable=true;}
 const count=(field:"crm_status"|"meta_status",value:string)=>entries.filter(x=>x[field]===value).length;
 return <main style={{margin:"auto",maxWidth:1000,padding:"32px 22px"}}>
  <p><Link href="/dashboard/admin/customers">← Clientes</Link></p>
  <h1>Mensuração e CRM</h1>
  <p>Últimos 150 fatos comerciais. Estes totais não representam o faturamento contratual acumulado.</p>
  {unavailable?<p role="status">Migração comercial ainda não aplicada. Nenhuma sincronização disponível.</p>:null}
  <h2>Integrações</h2>
  <p>Processamento: {status.enabled?"habilitado":"desabilitado"} · Meta CAPI: {status.metaConfigured?"configurada":"aguardando credenciais"} · CRM: {status.crmConfigured?"configurado":"aguardando conexão"}</p>
  <h2>Fila comercial</h2>
  <p>CRM: {count("crm_status","sent")} enviados · {count("crm_status","pending")} pendentes · {count("crm_status","failed")} falharam</p>
  <p>Meta CAPI: {count("meta_status","sent")} enviados · {count("meta_status","pending")} pendentes · {count("meta_status","failed")} falharam · {count("meta_status","skipped")} não elegíveis</p>
  <table style={{width:"100%"}}><thead><tr><th>Evento</th><th>CRM</th><th>Meta</th><th>Ocorrido</th></tr></thead>
  <tbody>{entries.map((e,i)=><tr key={i}><td>{e.event_name}</td><td>{e.crm_status}</td><td>{e.meta_status}</td><td>{new Date(e.occurred_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})}</td></tr>)}</tbody></table>
  <p>Sem exposição de credenciais, e-mails ou dados pessoais nesta tela.</p>
 </main>;
}
