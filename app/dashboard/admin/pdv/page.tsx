import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { AdminShell, RelativeTime } from "../admin-shell";
import styles from "../admin.module.css";
import { setPdvPaused, provisionPdv, configurePdv } from "./actions";
import Link from "next/link";
import {projectModuleSale} from "@/src/lib/pdv-module-sales";

export const dynamic="force-dynamic";
export const metadata={title:"Integrações de vendas | Admin MonitorIA"};
const messages:Record<string,string>={
  saved:"Alteração registrada. O computador receberá a configuração no próximo contato.",
  conflict:"Não foi possível alterar. Atualize a página e confira a configuração.",
  invalid:"Solicitação inválida.",disabled:"Piloto desativado.",unavailable:"Integração indisponível.",
};

export default async function Page({searchParams}:{searchParams:Promise<{result?:string; module?:string; sales?:string}>}) {
  const user=await requireInternalOperator();
  const query=await searchParams;
  const enabled=process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED==="true";
  const admin=enabled?createAdminClient():null;
  const result=admin?await admin.from("agent_pdv_modules")
    .select("id,organization_id,site_id,provider,branch_code,enabled,paused,revision,updated_at,activated_at,ready_revision,ready_at")
    .order("updated_at",{ascending:false}).limit(100):null;
  const salesModule=result?.data?.find(m=>m.id===query.sales);
  const [receiptRows,saleBindings]=salesModule&&admin?await Promise.all([
    admin.from("agent_pdv_receipts").select("module_id,sale_id,terminal_id,revision,receipt").eq("module_id",salesModule.id).order("received_at",{ascending:false}).limit(50),
    admin.from("agent_pdv_terminals").select("module_id,terminal_id,camera_id,zone_id").eq("module_id",salesModule.id),
  ]):[null,null];
  const sales=salesModule&&!receiptRows?.error&&!saleBindings?.error?(receiptRows?.data??[]).flatMap(row=>{const sale=projectModuleSale(salesModule,row,saleBindings?.data??[]);return sale?[sale]:[]}):[];
  const selected=result?.data?.find(m=>m.id===query.module&&m.provider==="syndata"&&m.paused);
  const detail=selected&&admin?await admin.from("agent_pdv_modules").select("config,activated_at,revision")
    .eq("id",selected.id).maybeSingle():null;
  const [cameraResult, bindingResult]=selected&&admin?await Promise.all([
    admin.from("cameras").select("id,name").eq("organization_id",selected.organization_id).eq("site_id",selected.site_id),
    admin.from("agent_pdv_terminals").select("terminal_id,camera_id,zone_id").eq("module_id",selected.id).order("terminal_id"),
  ]):[null,null];
  const cameraIds=(cameraResult?.data??[]).map(c=>c.id);
  const profiles=selected&&admin&&cameraIds.length?await admin.from("camera_profiles").select("id,camera_id")
    .eq("organization_id",selected.organization_id).eq("is_active",true).in("camera_id",cameraIds):null;
  const profileIds=(profiles?.data??[]).map(p=>p.id);
  const zones=selected&&admin&&profileIds.length?await admin.from("camera_zones").select("id,name,camera_profile_id")
    .eq("organization_id",selected.organization_id).eq("zone_type","service").in("camera_profile_id",profileIds):null;
  const options=(zones?.data??[]).flatMap(z=>{
    const p=profiles?.data?.find(x=>x.id===z.camera_profile_id);
    const c=cameraResult?.data?.find(x=>x.id===p?.camera_id);
    return c?[{value:c.id+":"+z.id,label:c.name+" — "+z.name}]:[];
  });
  const current=(detail?.data?.config??{}) as Record<string,unknown>;
  const value=(k:string,fallback:string)=>typeof current[k]==="string"||typeof current[k]==="number"?String(current[k]):fallback;
  const mappedSessions=(terminal:string|undefined)=>terminal&&current.sessionTerminalMap&&typeof current.sessionTerminalMap==="object"?
    Object.entries(current.sessionTerminalMap).filter(([,t])=>t===terminal).map(([s])=>s).join(", "):"";
  return <AdminShell admin={{email:user.email}} active="operations"
    eyebrow="OPERAÇÃO · PILOTO" title="Integrações de vendas"
    description="Gerencie os módulos de vendas vinculados às instalações autorizadas.">
    <section className={styles.panel}>
      <div className={styles.panelHeader}><div><h2>Instalações PDV</h2>
        <p>A configuração ativa não comprova que o computador está online ou que as vendas estão sendo recebidas.</p></div></div>
      {query.result&&messages[query.result]&&<p role="status">{messages[query.result]}</p>}
      {!enabled?<p>O piloto está desativado. Nenhuma consulta a integrações foi realizada.</p>:
       result?.error?<p>Não foi possível carregar as integrações.</p>:
       !result?.data?.length?<p>Nenhuma instalação autorizada encontrada.</p>:
       <div className={styles.tableWrap}><table className={styles.table}>
         <thead><tr><th>Instalação / local</th><th>Sistema</th><th>Configuração</th><th>Atualização</th><th>Ação</th></tr></thead>
         <tbody>{result.data.map(m=><tr key={m.id}>
           <td><strong>{m.id}</strong><small>Local: {m.site_id}</small></td>
           <td>{m.provider==="syndata"?"Syndata":m.provider}<small>Loja: {m.branch_code}</small></td>
           <td>{!m.enabled?"Desabilitada":m.paused?"Pausada":"Autorizada"}<small>Revisão {m.revision}</small>{m.paused&&!m.activated_at&&<small>{m.ready_revision===m.revision&&m.ready_at&&Date.now()-Date.parse(m.ready_at)<900000?"Leitura local verificada":"Aguardando verificação local"}</small>}</td>
           <td><RelativeTime value={m.updated_at}/></td>
           <td><Link href={"/dashboard/admin/pdv?sales="+m.id}>Vendas recebidas</Link>{m.enabled&&m.paused&&<Link href={"/dashboard/admin/pdv?module="+m.id}>Configurar</Link>}{m.enabled&&<form action={setPdvPaused}>
             <input type="hidden" name="moduleId" value={m.id}/>
             <input type="hidden" name="revision" value={m.revision}/>
             <input type="hidden" name="operation" value={m.paused?"resume":"pause"}/>
             <button type="submit" disabled={m.paused&&!m.activated_at&&!(m.ready_revision===m.revision&&m.ready_at&&Date.now()-Date.parse(m.ready_at)<900000)}>{m.paused?(m.activated_at?"Retomar":"Ativar"):"Pausar"}</button>
           </form>}</td>
         </tr>)}</tbody>
       </table></div>}
    </section>
    {salesModule&&<section className={styles.panel}>
      <div className={styles.panelHeader}><div><h2>Últimos registros de vendas recebidos</h2>
        <p>Até 50 registros por ordem de recebimento ou revisão. Dados do sistema de vendas; evidência visual ainda não verificada.</p></div></div>
      {receiptRows?.error||saleBindings?.error?<p>Não foi possível consultar os registros.</p>:!sales.length?<p>Nenhum registro válido recebido.</p>:
      <div className={styles.tableWrap}><table className={styles.table}>
      <thead><tr><th>Horário da venda</th><th>Caixa</th><th>Itens registrados</th><th>Valor</th><th>Situação</th></tr></thead>
      <tbody>{sales.map(s=><tr key={s.key}><td>{new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Sao_Paulo"}).format(new Date(s.receivedAt))}</td>
        <td>{s.terminalId}</td><td>{s.registeredUnits}</td>
        <td>{s.totalAmount===null?"Não informado":new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(Number(s.totalAmount))}</td>
        <td>{s.isReversed?"Cancelada":"Recebida"}<small>Evidência não verificada</small></td></tr>)}</tbody>
      </table></div>}
    </section>}
    {enabled&&<section className={styles.panel}>
      <div className={styles.panelHeader}><div><h2>Autorizar nova instalação</h2>
        <p>Use uma instalação Windows previamente pareada e autorizada pelo cliente. O módulo começará pausado.</p></div></div>
      <form action={provisionPdv} style={{display:"grid",gap:12,maxWidth:560}}>
        <label>ID da instalação<input name="agentId" required placeholder="Identificador da instalação" /></label>
        <label>Código da loja na Syndata<input name="branch" required inputMode="numeric" /></label>
        <button type="submit">Autorizar módulo pausado</button>
      </form>
    </section>}
    {selected&&<section className={styles.panel}>
      <div className={styles.panelHeader}><div><h2>Configurar integração Syndata</h2>
        <p>Estabelecimento {selected.site_id}. As credenciais do banco são configuradas exclusivamente no computador autorizado.</p></div></div>
      {detail?.error||cameraResult?.error||bindingResult?.error||profiles?.error||zones?.error?
        <p>Não foi possível carregar a configuração e os vínculos.</p>:
      detail?.data?.activated_at?<p>A configuração está bloqueada após a primeira ativação para preservar o histórico das vendas.</p>:
      !options.length?<p>Cadastre e ative as zonas de atendimento da câmera antes de configurar os caixas.</p>:
      <form action={configurePdv} style={{display:"grid",gap:12,maxWidth:640}}>
        <input type="hidden" name="moduleId" value={selected.id}/>
        <input type="hidden" name="revision" value={detail?.data?.revision??selected.revision}/>
        <label>Endereço local do banco<input name="host" required defaultValue={value("host","localhost")}/></label>
        <label>Porta<input name="port" type="number" min={1} max={65535} required defaultValue={value("port","3050")}/></label>
        <label>Alias ou caminho local<input name="database" required defaultValue={value("database","")}/></label>
        <label>Driver<select name="driver" defaultValue={value("driver","modern")}><option value="modern">Firebird moderno</option><option value="legacy">Firebird legado</option></select></label>
        <label>Codificação<select name="charset" defaultValue={value("charset","UTF8")}>{["UTF8","WIN1252","ISO8859_1","NONE"].map(x=><option key={x}>{x}</option>)}</select></label>
        <label>Intervalo de consulta (segundos)<input name="pollSeconds" type="number" min={10} max={300} defaultValue={value("pollSeconds","30")} required/></label>
        {[1,2].map(i=>{
          const b=bindingResult?.data?.[i-1];
          return <fieldset key={i}><legend>Caixa {i}{i===2?" (opcional)":""}</legend>
            <label>Código do terminal<input name={"terminal"+i} required={i===1} defaultValue={b?.terminal_id??""}/></label>
            <label>Sessões explicitamente confirmadas (opcional)<input name={"sessions"+i} maxLength={180} defaultValue={mappedSessions(b?.terminal_id)} placeholder="Ex.: 3, 4"/></label>
            <label>Zona da câmera<select name={"zone"+i} required={i===1} defaultValue={b?b.camera_id+":"+b.zone_id:""}>
              <option value="">Selecione a zona</option>{options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
            </select></label>
          </fieldset>;
        })}
        <button type="submit">Salvar configuração sem ativar</button>
      </form>}
    </section>}
  </AdminShell>;
}
