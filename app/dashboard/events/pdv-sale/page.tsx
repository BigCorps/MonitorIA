import Link from "next/link";
import {notFound,redirect} from "next/navigation";
import {requireAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadPdvMonitoringSales} from "@/src/pdv-legal/monitoring-sales";
import {fiscalSaleEventDisplay} from "@/src/pdv-legal/fiscal-event-display";
import {formatMonitoringDateTime} from "@/src/lib/monitoring-display";
import {DashboardSidebar} from "../../dashboard-sidebar";
import styles from "./sale-details.module.css";

export const metadata={title:"Acontecimento fiscal · PDV"};
export const dynamic="force-dynamic";
type SearchParams=Promise<Record<string,string|string[]|undefined>>;
const scalar=(v:string|string[]|undefined)=>typeof v==="string"?v:"";
const fmt=(v:string)=>formatMonitoringDateTime(v,"America/Sao_Paulo");
const units=(v:number)=>new Intl.NumberFormat("pt-BR",{maximumFractionDigits:3}).format(v);
export default async function FiscalEventPage({searchParams}:{searchParams:SearchParams}){
 const user=await requireAuthenticatedUser();
 const org=await getCurrentOrganization(user.id);
 if(!org)redirect("/onboarding");
 const params=await searchParams,key=scalar(params.key),at=scalar(params.at);
 const timestamp=Date.parse(at);
 if(key.length>500||!key||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(at)||
    !Number.isFinite(timestamp)||timestamp>Date.now()+60000)notFound();
 // An exact four-minute receipt window keeps the authorized server-side
 // snapshot bounded even in busy stores, never trusting the URL's org/terminal.
 const snapshot=await loadPdvMonitoringSales({
  organizationId:org.id,fromIso:new Date(timestamp-120000).toISOString(),
  toIso:new Date(timestamp+120001).toISOString(),
 });
 const sale=snapshot.connected?snapshot.sales.find(item=>item.key===key&&
  Math.abs(Date.parse(item.receivedAt)-timestamp)<1000):undefined;
 if(!sale)notFound();
 const fields=sale.key.split(":").map(decodeURIComponent);
 if(fields.length!==4||fields[0]!==org.id||fields[1]!==sale.branchCode||
    fields[2]!==sale.terminalId||!fields[3]||fields[3].length>200)notFound();
 const data=await createAdminClient().from("pdv_legal_sale_items")
  .select("product_code,sale_reference,quantity,is_cancelled,moved_at,cancelled_at")
  .eq("organization_id",org.id).eq("branch_code",sale.branchCode)
  .eq("terminal_id",sale.terminalId).eq("sale_id",fields[3])
  .order("line_position",{ascending:true}).limit(251);
 const items=data.error||!data.data?null:data.data.slice(0,250);
 const truncated=Boolean(data.data&&data.data.length>250);
 const fiscal=fiscalSaleEventDisplay(sale);
 return <main className="dashboard-shell">
  <DashboardSidebar organizationName={org.name} userEmail={user.email} active="events"/>
  <section className="dashboard-content">
   <header className={styles.top}>
    <Link href="/dashboard/events">← Voltar aos acontecimentos</Link>
    <span>ACONTECIMENTO · FONTE FISCAL CONECTADA</span>
    <h1>{fiscal.headline}</h1>
    <p>{fiscal.summary}</p>
   </header>
   <section className={styles.panel} aria-label="Dados fiscais da venda">
    <h2>Registro do PDV Legal</h2>
    <dl className={styles.facts}>
     <div><dt>Caixa</dt><dd>{sale.zoneName?`${sale.zoneName} · ${sale.terminalId}`:sale.terminalId}</dd></div>
     <div><dt>Filial</dt><dd>{sale.branchCode}</dd></div>
     <div><dt>Registro recebido</dt><dd>{fmt(sale.receivedAt)}</dd></div>
     {sale.openedAt?<div><dt>Abertura fiscal</dt><dd>{fmt(sale.openedAt)}</dd></div>:null}
     <div><dt>Situação</dt><dd>{fiscal.status}</dd></div>
     <div><dt>Unidades registradas</dt><dd>{units(sale.registeredUnits)}</dd></div>
     <div><dt>Unidades canceladas</dt><dd>{units(sale.cancelledUnits)}</dd></div>
     <div><dt>Valor informado</dt><dd>{sale.totalAmount===null?"Não informado":new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(sale.totalAmount)}</dd></div>
    </dl>
   </section>
   <section className={styles.panel} aria-label="Itens do cupom">
    <h2>Itens informados pelo caixa</h2>
    {items===null?<p>Não foi possível consultar os itens neste momento. O registro fiscal permanece preservado.</p>:
     items.length===0?<p>Não há itens detalhados disponíveis neste cupom.</p>:
     <div className={styles.itemList}>
      {items.map((item,index)=><div className={styles.item} key={index}>
       <strong>{item.sale_reference||item.product_code||`Item ${index+1}`}</strong>
       <span>{Number.isFinite(Number(item.quantity))?`${units(Number(item.quantity))} unidade(s)`:"Quantidade não informada"}</span>
       <span>{item.is_cancelled?"Item cancelado":"Registro fiscal"}</span>
      </div>)}
     </div>}
    {truncated?<p>Lista limitada a 250 itens; consulte o PDV para o histórico completo.</p>:null}
   </section>
   <section className={styles.warning} aria-label="Situação da conferência visual">
    <h2>Conferência com a câmera</h2>
    <p>O registro fiscal confirma apenas o que o sistema de caixa transmitiu.
     Ainda não foi comprovada uma correspondência única entre esta venda e uma sequência visual.
     A análise dos movimentos, a calibração dos relógios e a revisão das evidências são etapas independentes.</p>
    <Link href="/dashboard/events">Ver vídeos e acontecimentos do monitoramento</Link>
   </section>
  </section>
 </main>;
}
