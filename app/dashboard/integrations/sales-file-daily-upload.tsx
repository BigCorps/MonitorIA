"use client";
import {useState} from "react";
import type {FileUploadModule} from "@/src/pdv/file-upload-boundary";
import {SalesCsvDropzone} from "./sales-csv-dropzone";
import styles from "./sales-file-diagnostic.module.css";
type Result={state:"committed"|"review_required";rows:number;inserted:number;duplicates:number;conflicts:number;rejected:number;blocked:number;missing?:number};
function isResult(value:unknown):value is Result{
 if(!value||typeof value!=="object")return false;
 const v=value as Record<string,unknown>;
 return (v.state==="committed"||v.state==="review_required")&&
 ["rows","inserted","duplicates","conflicts","rejected","blocked"].every(k=>typeof v[k]==="number"&&Number.isSafeInteger(v[k])&&Number(v[k])>=0)&&(v.missing===undefined||(typeof v.missing==="number"&&Number.isSafeInteger(v.missing)&&v.missing>=0));
}
export function SalesFileDailyUpload({modules}:{modules:FileUploadModule[]}){
 const [moduleId,setModuleId]=useState(modules.length===1?modules[0].id:"");
 const [file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[result,setResult]=useState<Result|null>(null);
 const selected=modules.find(m=>m.id===moduleId);
 const extension=selected?.format.toUpperCase();
 function clear(){setMessage("");setResult(null);}
 function choose(next:File|null){
  clear();
  if(next&&selected&&!next.name.toLowerCase().endsWith("."+selected.format)){
   setFile(null);setMessage("Selecione um relatório "+extension+".");return;
  }
  setFile(next);
 }
 async function send(){
  if(!selected||!file||busy)return;
  clear();setBusy(true);
  try{
   const body=new FormData();body.set("moduleId",selected.id);body.set("file",file);
   const response=await fetch("/api/integrations/sales-file-import",{method:"POST",body,cache:"no-store"});
   const data:unknown=await response.json();
   if(!response.ok){
    const err=data as {message?:unknown}|null;
    setMessage(typeof err?.message==="string"?err.message:"Não foi possível concluir o carregamento.");return;
   }
   if(!isResult(data))throw Error("invalid_result");
   setResult(data);
   if(data.state==="committed")setFile(null);
  }catch{setMessage("Não foi possível confirmar o resultado. Você pode reenviar o mesmo relatório sem duplicar registros.");}
  finally{setBusy(false);}
 }
 return <section className={styles.card} aria-labelledby="daily-sales-title">
  <header><h2 id="daily-sales-title">Carregamento diário de vendas</h2>
   <p>Envie o relatório exportado do seu sistema no formato homologado.</p></header>
  <div className={styles.fields}>
   {modules.length>1?<label>Integração de vendas<select className={styles.moduleSelect} value={moduleId} disabled={busy} onChange={e=>{setModuleId(e.target.value);setFile(null);clear();}}>
    <option value="">Selecione a unidade e os caixas</option>
    {modules.map(m=><option value={m.id} key={m.id}>{m.label} · {m.format.toUpperCase()}</option>)}</select></label>:
    <div className={styles.receipt}><strong>Unidade e caixas</strong><p>{selected?.label} · {extension}</p></div>}
   <SalesCsvDropzone file={file} disabled={busy||!selected} onSelect={choose} onError={m=>{setFile(null);clear();setMessage(m);}}/>
  </div>
  <p className={styles.note}>Não inclua dados pessoais de consumidores. A MonitorIA confere os registros e evita duplicatas. O carregamento não confirma disponibilidade de vídeo ou resultado da análise.</p>
  <button type="button" className={styles.primary} disabled={busy||!file||!selected} onClick={send}>{busy?"Carregando…":"Carregar relatório"}</button>
  {message&&<p role="alert" className={styles.error}>{message}</p>}
  {result&&<div className={styles.result} aria-live="polite">
   <h3>{result.state==="committed"?"Relatório recebido":"Relatório requer revisão"}</h3>
   <p>{result.rows.toLocaleString("pt-BR")} linhas lidas · {result.inserted.toLocaleString("pt-BR")} registros novos · {result.duplicates.toLocaleString("pt-BR")} já recebidos</p>
   {result.state==="review_required"&&<p className={styles.error}>Nenhum registro novo foi importado. {result.rejected} inválido(s), {result.conflicts} em conflito e {result.blocked} bloqueado(s). {result.missing!==undefined&&result.missing>0?result.missing+" registro(s) anterior(es) ausente(s) na nova exportação. ":""}Confira a exportação e, se necessário, fale com o suporte.</p>}
  </div>}
 </section>;
}
