import Link from "next/link";
import {requireInternalOperator} from "@/src/lib/internal-operator";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {changeLeadStatus} from "./actions";

export const dynamic="force-dynamic";
export const metadata={title:"Pré-qualificação comercial | MonitorIA"};
const gradeLabel:Record<string,string>={hot:"Quente Standard",vip:"Quente VIP",warm:"Morno",review:"Avaliação técnica"};
const statusLabel:Record<string,string>={new:"Novo",contacted:"Contatado",qualified:"Qualificado",closed:"Encerrado"};
type Lead={
 id:string;lead_name:string;company_name:string;lead_email:string;whatsapp:string;
 answers:Record<string,string>;grade:string;lead_status:string;created_at:string;
 utm_source:string|null;utm_campaign:string|null;
};
export default async function QualificationLeadsPage(){
 await requireInternalOperator();
 let leads:Lead[]=[];
 let unavailable=false;
 try{
  const admin=createAdminClient();
  const result=await admin.from("marketing_lead_qualifications")
   .select("id,lead_name,company_name,lead_email,whatsapp,answers,grade,lead_status,created_at,utm_source,utm_campaign")
   .order("created_at",{ascending:false}).limit(150);
  if(result.error)unavailable=true;
  else leads=(result.data||[]) as Lead[];
 }catch{unavailable=true;}
 return <main style={{maxWidth:1160,margin:"auto",padding:"32px 22px",fontFamily:"system-ui"}}>
  <p><Link href="/dashboard/admin/customers">← Área comercial</Link></p>
  <h1>Pré-qualificaçãa MonitorIA</h1>
  <p>Leads dos anúncios · Quente Standard, VIP, morno e revisão técnica. Somente operadores internos.</p>
  {unavailable?<p role="status">Carteira ainda indisponível: é necessário aplicar a migração comercial com autorização antes de utilizar dados reais. O Preview não registra contatos.</p>:null}
  {!unavailable&&leads.length===0?<p>Nenhuma oportunidade registrada ainda.</p>:null}
  <div style={{display:"grid",gap:14}}>
  {leads.map(lead=><article key={lead.id} style={{border:"1px solid #456",borderRadius:12,padding:20}}>
   <div style={{display:"flex",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
    <div>
     <h2 style={{margin:"0 0 6px"}}>{lead.company_name}</h2>
     <div>{lead.lead_name} · {gradeLabel[lead.grade]||lead.grade}</div>
    </div>
    <span>{new Date(lead.created_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})}</span>
   </div>
   <p>WhatsApp: <a href={"https://wa.me/"+lead.whatsapp.replace(/\D/g,"")} target="_blank" rel="noopener noreferrer">{lead.whatsapp}</a> · E-mail: <a href={"mailto:"+lead.lead_email}>{lead.lead_email}</a></p>
   <p>Câmeras: {lead.answers?.cameras||"—"} · Gravação: {lead.answers?.recording||"—"} · Computador: {lead.answers?.computer||"—"} · Urgência: {lead.answers?.urgency||"—"} · Objetivo: {lead.answers?.goal||"—"}</p>
   <p>Origem: {lead.utm_source||"Direto"} · Campanha: {lead.utm_campaign||"Não informada"}</p>
   <form action={changeLeadStatus} style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}>
    <input type="hidden" name="id" value={lead.id}/>
    <label>Status <select name="status" defaultValue={lead.lead_status}>
     {Object.entries(statusLabel).map(([key,label])=><option key={key} value={key}>{label}</option>)}
    </select></label>
    <button type="submit">Salvar status</button>
   </form>
  </article>)}
  </div>
 </main>;
}
