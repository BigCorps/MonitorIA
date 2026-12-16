"use client";
import {useState} from "react";
import {diagnoseSalesCsv,MAX_CSV_BYTES,type CsvDiagnostic} from "@/src/pdv/csv-sales-diagnostic";
import {SalesCsvDropzone} from "./sales-csv-dropzone";
import styles from "./sales-file-diagnostic.module.css";

const statusLabels:Record<string,string>={new:"Aguardando avaliação",reviewing:"Em avaliação",waiting_vendor:"Aguardando informações",approved:"Diagnóstico aprovado · configuração pendente",declined:"Requer nova avaliação",implemented:"Avaliação concluída"};
export function SalesFileDiagnostic({previous}:{previous:{status:string;provider:string;createdAt:string}|null}){
 const [file,setFile]=useState<File|null>(null),[provider,setProvider]=useState(previous?.provider??""),[report,setReport]=useState<CsvDiagnostic|null>(null),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const [sending,setSending]=useState(false),[sent,setSent]=useState("");
 async function analyze(){
  setReport(null);setError("");setSent("");
  if(!file||!provider.trim()){setError("Informe o sistema utilizado e selecione um arquivo de vendas.");return;}
  if(!/\.(csv|xlsx)$/i.test(file.name)||file.size>MAX_CSV_BYTES){setError("Selecione um arquivo CSV ou Excel (.xlsx) de até 750 KB.");return;}
  setBusy(true);
  try{
   if(/\.xlsx$/i.test(file.name)){
    const body=new FormData();body.set("provider",provider.trim());body.set("file",file);body.set("action","preview");
    const response=await fetch("/api/integrations/sales-file-diagnostic",{method:"POST",body});
    const result=await response.json();
    if(!response.ok||!result.report)throw Error(result.message||"Não foi possível analisar o Excel.");
    setReport(result.report);
   }else setReport(diagnoseSalesCsv(new Uint8Array(await file.arrayBuffer())));
  }
  catch(e){setError(e instanceof Error?e.message:"Não foi possível analisar o arquivo.");}
  finally{setBusy(false);}
 }
 async function send(){
  if(!report||!file||sending||busy||sent)return;
  setSending(true);setError("");
  try{
   const body=new FormData();body.set("provider",provider.trim());body.set("file",file);
   const response=await fetch("/api/integrations/sales-file-diagnostic",{method:"POST",body});
   const result=await response.json();
   if(!response.ok)throw Error(result.message||"Não foi possível enviar o diagnóstico.");
   setSent("Diagnóstico enviado para avaliação. Referência: "+result.requestId);
  }catch(e){setError(e instanceof Error?e.message:"Não foi possível enviar o diagnóstico.");}
  finally{setSending(false);}
 }
 function clear(){setReport(null);setError("");setSent("");}
 const stateLabels={found:"Identificado",missing:"Não encontrado",ambiguous:"Ambíguo",review:"Requer revisão"};
 return <section className={styles.card} id="integracao-arquivo-vendas">
  <header><h2>Integração por arquivo de vendas</h2><p>Envie o primeiro relatório de vendas para identificarmos os campos disponíveis e preparar a integração com as câmeras.</p></header>
  {previous&&<div className={styles.receipt}><strong>{statusLabels[previous.status]??"Em avaliação"}</strong><p>{previous.provider} · Enviado em {new Date(previous.createdAt).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"})}</p></div>}
  <div className={styles.fields}>
   <label>Sistema utilizado<input value={provider} maxLength={120} disabled={busy||sending} placeholder="Ex.: Onii, SMB Store ou outro ERP" onChange={e=>{setProvider(e.target.value);clear();}}/></label>
   <SalesCsvDropzone file={file} disabled={busy||sending} onSelect={next=>{setFile(next);clear();}} onError={message=>{setFile(null);clear();setError(message);}}/>
  </div>
  <p className={styles.note}>Exporte uma amostra de vendas com cabeçalhos em CSV ou Excel (.xlsx), com uma única tabela. Não inclua nomes, CPF, cartões, telefones ou outros dados pessoais de consumidores.</p>
  {file&&/\.xlsx$/i.test(file.name)&&<p className={styles.note}>O Excel é analisado no servidor, sem guardar o arquivo original ou importar vendas.</p>}
  <button type="button" className={styles.primary} onClick={analyze} disabled={busy||sending||!file||!provider.trim()}>{busy?"Analisando…":"Analisar arquivo"}</button>
  {error&&<p role="alert" className={styles.error}>{error}</p>}
  {report&&<div className={styles.result} aria-live="polite">
   <h3>Diagnóstico preliminar</h3>
   <p>{report.rows.toLocaleString("pt-BR")} linhas de dados · {report.columns} colunas · {report.encoding} · Cabeçalho na linha {report.headerRow}</p>
   <p className={report.blocking.length?styles.error:styles.note}>{report.blocking.length?"Campos essenciais a resolver: "+report.blocking.join(", "):"Campos essenciais identificados. Precisamos validar o significado, o fuso horário e os vínculos dos caixas antes da importação diária."}</p>
   <div className={styles.tableWrap}><table><thead><tr><th>Informação</th><th>Colunas encontradas</th><th>Situação</th></tr></thead><tbody>{report.fields.map(f=><tr key={f.key}><td>{f.label}{f.required&&<small> · Essencial</small>}</td><td>{f.columns.join(" / ")||"—"}</td><td className={f.state==="found"?styles.found:styles.pending}>{stateLabels[f.state]}{f.state==="review"&&` (${f.nonEmpty}/${report.rows} preenchidas)`}</td></tr>)}</tbody></table></div>
   {report.unmapped.length>0&&<p>Colunas não mapeadas: {report.unmapped.join(", ")}.</p>}
   {report.warnings.map(w=><p key={w} className={styles.note}>{w}</p>)}
   <p className={styles.note}>O envio registra somente o diagnóstico estrutural para a equipe da MonitorIA, sem guardar o arquivo original ou valores das linhas. O carregamento diário será liberado após a validação do formato e dos vínculos de cada unidade. Nenhuma venda é importada nesta etapa.</p>
   <button type="button" className={styles.primary} disabled={sending||busy||!!sent} onClick={send}>{sending?"Enviando…":"Enviar diagnóstico para avaliação"}</button>
   {sent&&<p role="status" className={styles.found}>{sent}</p>}
  </div>}
 </section>;
}

