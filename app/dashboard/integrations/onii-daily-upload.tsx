"use client";
import {useState} from "react";
import {SalesCsvDropzone} from "./sales-csv-dropzone";
import styles from "./sales-file-diagnostic.module.css";
export function OniiDailyUpload({modules}:{modules:{id:string;label:string}[]}){
 const [id,setId]=useState(modules[0]?.id??""),[file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState(false);
 async function send(){
  if(!file||!id||busy)return;
  setBusy(true);setMessage("");setError(false);
  try{
   const body=new FormData();body.set("module",id);body.set("file",file);
   const response=await fetch("/api/integrations/sales-file-daily",{method:"POST",body});
   const result=await response.json();
   if(!response.ok)throw Error(result.message||"Importação indisponível.");
   setMessage("Relatório de "+result.date+": "+result.published+" novas vendas no painel, "+result.existing+" registros já recebidos, "+result.unpaid+" registros sem pagamento confirmado e "+result.outsideScope+" pagamentos fora do período autorizado. "+(result.automaticEvidence?"Os vídeos disponíveis serão recuperados e encaminhados para análise automaticamente.":"A conferência visual é independente."));
  }catch(e){setError(true);setMessage(e instanceof Error?e.message:"Importação indisponível.");}
  finally{setBusy(false);}
 }
 return <>
  <p className={styles.found}>Onii · integração por arquivo habilitada</p>
  <p>Envie o relatório completo do dia anterior, com os itens das transações. Somente vendas do período de monitoramento autorizado serão exibidas.</p>
  <div className={styles.fields}>
   <label>Unidade<select value={id} disabled={busy} onChange={e=>{setId(e.target.value);setMessage("");}}>{modules.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
   <SalesCsvDropzone file={file} disabled={busy} onSelect={f=>{setFile(f);setMessage("");}} onError={m=>{setError(true);setMessage(m);}}/>
  </div>
  <button type="button" className={styles.primary} onClick={send} disabled={busy||!file||!id}>{busy?"Importando…":"Carregar relatório"}</button>
  {message&&<p role={error?"alert":"status"} className={error?styles.error:styles.found}>{message}</p>}
 </>;
}
