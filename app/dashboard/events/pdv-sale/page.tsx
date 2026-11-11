import Link from "next/link";
import {notFound,redirect} from "next/navigation";
import {requireAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadPdvMonitoringSales} from "@/src/pdv-legal/monitoring-sales";
import {fiscalSaleEventDisplay} from "@/src/pdv-legal/fiscal-event-display";
import {loadPdvSaleVisualEvidence,pdvSaleFrameHref} from "@/src/pdv-legal/sale-visual-evidence";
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
 const visual=(await loadPdvSaleVisualEvidence({organizationId:org.id,sales:snapshot.sales})).get(sale.key);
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
   <section className={styles.panel} aria-label="Imagens e interpretação da câmera">
    <h2>O que a câmera registrou nesta venda</h2>
    {visual?.images.length?(
     <>
      <p>{visual.description}</p>
      {visual.shared?<p className={styles.caution}>Estas imagens abrangem um período com mais de uma venda próxima no mesmo caixa. Confira o horário e o vídeo antes de atribuir um movimento a este cupom.</p>:null}
      <div className={styles.gallery}>
       {visual.images.map((image,index)=><a key={image.saleClipId??(image.sessionId+"-"+image.evidenceId)}
         href={pdvSaleFrameHref(image)} target="_blank" rel="noreferrer" title={"Abrir imagem "+(index+1)}>
         <img loading={index<4?"eager":"lazy"} src={pdvSaleFrameHref(image)}
           alt={"Imagem "+(index+1)+" registrada pela câmera próxima ao horário da venda"}/>
        </a>)}
      </div>
      {visual.movements.length?(
       <div className={styles.analysis}>
        <h3>Interpretação da IA</h3>
        <ul>{visual.movements.map((movement,index)=><li key={index}>{movement}</li>)}</ul>
       </div>
      ):null}
     </>
    ):(
     <p>As imagens desta venda ainda não estão disponíveis. O registro do caixa foi preservado e continuará aparecendo aqui.</p>
    )}
    <h3>Vídeo da câmera</h3>
    {visual?.videos.length?(
     <div className={styles.videos}>
      {visual.videos.map(video=><div key={video.saleClipId??video.assetId}>
       <video controls playsInline preload="metadata">
        <source src={video.saleClipId?"/api/pdv/sale-clips/"+video.saleClipId:"/api/storage-assets/"+video.assetId} type="video/mp4"/>
        O navegador não conseguiu reproduzir este vídeo.
       </video>
       <small>{video.saleClipId?"Trecho real da gravação referente ao período do cupom fiscal.":"Gravação da câmera próxima ao horário da venda."}</small>
      </div>)}
     </div>
    ):<p>{visual?.videoStatus==="incomplete"
       ?"O vídeo deste atendimento ficou incompleto. A equipe poderá revisar a falha; as imagens disponíveis seguem acessíveis."
       :"O vídeo do atendimento ainda está sendo preparado. As imagens disponíveis seguem acessíveis acima."}</p>}
    <p className={styles.caution}>A correspondência de horário ajuda a localizar as imagens, mas a quantidade de produtos e eventuais divergências só podem ser confirmadas depois da conferência visual.</p>
   </section>
  </section>
 </main>;
}
