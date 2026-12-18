"use client";

import {useState,useRef} from "react";
import type {OperationalCameraCost} from "@/src/lib/operational-cost-data";
import {estimatedOperationalCost,nonnegativeNumber,reconcileVercelFocus,storageMonthProjection,type FocusReconciliation} from "@/src/lib/operational-cost-values";
import {AdminMetric} from "../../admin-metric";
import styles from "../../admin.module.css";
import {money,number,timestamp} from "./cost-format";

const allocations=[
  ["Vercel (transferências, builds, funções e demais serviços)","vercel"],
  ["Supabase (armazenamento)","storage"],
  ["Supabase (egress e demais serviços)","supabase"],
  ["VMs e infraestrutura local","vm"],
  ["GitHub Actions","github"],
  ["Outros custos não incluídos na estimativa de IA","other"],
] as const;

export function CameraCosts({cameras,month,aiEstimate}:{cameras:OperationalCameraCost[];month:string;aiEstimate:number|null}){
  const [rate,setRate]=useState("");
  const [values,setValues]=useState<Record<string,string>>({});
  const storageRate=nonnegativeNumber(rate);
  const total=estimatedOperationalCost(aiEstimate,allocations.map(([,key])=>nonnegativeNumber(values[key])));
  return <>
    <section className={styles.panel}>
      <div className={styles.panelHeader}><div><h2>Custos por câmera</h2><p>IA: estimativa registrada no mês. Armazenamento: inventário atual de metadados, não histórico nem fatura.</p></div></div>
      <div className={styles.formGrid}>
        <label>Tarifa de armazenamento (US$/GB-mês, opcional)
          <input type="number" min="0" step="any" value={rate} onChange={event=>setRate(event.target.value)} placeholder="Consultar tarifa do contrato"/>
        </label>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}><thead><tr><th>Câmera</th><th>IA estimada</th><th>Chamadas IA</th><th>Acontecimentos</th><th>GB em metadados</th><th>Storage 30d projetado</th><th>Último rollup</th></tr></thead>
          <tbody>{cameras.map(camera=><tr key={camera.id}><td><strong>{camera.name}</strong></td><td>{money(camera.estimatedAiUsd)}<small>Produção {money(camera.productionAiUsd)} · Testes {money(camera.experimentalAiUsd)}</small></td><td>{number(camera.modelCalls)}</td><td>{number(camera.events)}</td><td>{number(camera.storageBytes===null?null:camera.storageBytes/1e9)}</td><td>{money(storageMonthProjection(camera.storageBytes,storageRate))}</td><td>{timestamp(camera.updatedAt)}</td></tr>)}
          {!cameras.length?<tr><td colSpan={7}>Nenhuma câmera nesta página.</td></tr>:null}</tbody></table>
      </div>
      <p className={styles.notice}>A projeção de Storage pressupõe o volume atual constante por um mês (GB decimal). Não inclui franquias, egress, impostos ou descontos e não entra automaticamente no custo total. Os custos compartilhados ainda não têm rateio comprovado por câmera.</p>
    </section>
    <section className={styles.panel} style={{marginTop:18}}>
      <div className={styles.panelHeader}><div><h2>Estimativa operacional da organização</h2><p>Período {month}. Informe somente despesas atribuídas a esta organização no mesmo período, sem contar IA novamente. Os valores ficam nesta tela e não alteram faturas, configurações ou cobranças.</p></div></div>
      <div className={styles.formGrid}>
        {allocations.map(([label,key])=><label key={key}>{label} · US$<input inputMode="decimal" type="number" min="0" step="any" value={values[key]??""} onChange={event=>setValues(prev=>({...prev,[key]:event.target.value}))} placeholder="Não informado"/></label>)}
      </div>
      <div className={styles.formGrid}>
        <AdminMetric title="IA registrada (estimativa)" value={money(aiEstimate)}/>
        <AdminMetric title="Total estimado com rateios" value={money(total)} subtitle={total===null?"Preencha todas as despesas; zero somente se comprovado":"IA estimada + despesas informadas; não é fatura"} emphasized/>
      </div>
    </section>
  </>;
}

export function VercelCostReview(){
  const [result,setResult]=useState<FocusReconciliation|null>(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);
  const revision=useRef(0);
  return <section className={styles.panel} style={{marginTop:18}}>
    <div className={styles.panelHeader}><div><h2>Vercel · conciliação de cobrança</h2><p>Importe uma exportação FOCUS completa do provedor em JSON/JSONL. A leitura é local no navegador; somente o identificador exato do projeto MonitorIA entra no subtotal, sem custos de outros produtos.</p></div></div>
    <div className={styles.formGrid}>
      <label>Arquivo completo (.json ou .jsonl)
        <input type="file" accept=".json,.jsonl,application/json,application/x-ndjson" onChange={async event=>{
          const current=++revision.current,file=event.currentTarget.files?.[0];setError("");setResult(null);setLoading(Boolean(file));
          if(!file)return;
          try{
            if(file.size>20_000_000)throw Error("Arquivo acima de 20 MB. Exporte um período menor.");
            const next=reconcileVercelFocus(await file.text());if(revision.current===current)setResult(next);
          }catch(e){if(revision.current===current)setError(e instanceof Error?e.message:"Não foi possível ler o arquivo.");}
          finally{if(revision.current===current)setLoading(false);}
        }}/>
      </label>
    </div>
    {loading?<p className={styles.notice} role="status">Conferindo arquivo…</p>:null}
    {error?<p className={styles.notice} role="alert">{error}</p>:null}
    {result?<><div className={styles.formGrid}>
      <AdminMetric title="Cobranças atribuídas à MonitorIA" value={money(result.projectBilledUsd)} subtitle={number(result.projectRecords)+" registros no arquivo"} emphasized/>
      <AdminMetric title="Cobranças sem projeto" value={money(result.unassignedBilledUsd)} subtitle={number(result.unassignedRecords)+" registros, não somados"}/>
      <AdminMetric title="Período do arquivo" value={timestamp(result.start)} subtitle={"até "+timestamp(result.end)}/>
    </div><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Serviço</th><th>Quantidade registrada</th><th>Cobrança USD</th></tr></thead><tbody>
      {result.groups.map(group=><tr key={group.service}><td>{group.service}</td><td>{group.quantities.length?group.quantities.map(q=><div key={q.unit}>{number(q.value)} {q.unit} <small>{q.records}/{group.records} registros com esta unidade</small></div>):"—"}</td><td>{money(group.billedUsd)}</td></tr>)}
    </tbody></table></div><p className={styles.notice}>Arquivo com {number(result.sourceRecords)} registros. {number(result.otherProjectRecords)} de outros projetos excluídos. O subtotal soma somente BilledCost dos registros atribuídos; não é garantia de exportação completa nem um rateio por câmera. Não some estas cobranças novamente aos rateios.</p></>:<p className={styles.notice}>Sem exportação carregada: transferências, CPU ativa, memória provisionada, invocações e builds faturados estão indisponíveis nesta tela.</p>}
  </section>;
}
