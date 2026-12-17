"use client";
import {useId,useRef,useState} from "react";
import {MAX_CSV_BYTES} from "@/src/pdv/csv-sales-diagnostic";
import styles from "./sales-file-diagnostic.module.css";

export function SalesCsvDropzone({file,disabled,onSelect,onError}:{
 file:File|null;disabled:boolean;onSelect:(file:File|null)=>void;onError:(message:string)=>void;
}){
 const id=useId(),input=useRef<HTMLInputElement>(null);
 const [dragging,setDragging]=useState(false);
 function choose(files:FileList|null){
  if(disabled||!files?.length)return;
  const next=files[0];
  if(files.length!==1||!/\.(csv|xlsx)$/i.test(next.name)||!next.size||next.size>MAX_CSV_BYTES){
   onError("Selecione um único arquivo CSV ou Excel (.xlsx) não vazio de até 750 KB.");return;
  }
  onSelect(next);
 }
 return <div className={styles.uploadField}>
  <span>Arquivo CSV ou Excel (até 750 KB)</span>
  <input id={id} ref={input} type="file" hidden accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={disabled}
   onChange={e=>{choose(e.currentTarget.files);e.currentTarget.value="";}}/>
  <button type="button" className={styles.dropzone} data-dragging={dragging}
   disabled={disabled} aria-label={file?"Trocar arquivo de vendas":"Selecionar CSV ou Excel"}
   aria-describedby={id+"-hint"} onClick={()=>input.current?.click()}
   onDragOver={e=>{e.preventDefault();if(!disabled){e.dataTransfer.dropEffect="copy";setDragging(true);}}}
   onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setDragging(false);}}
   onDrop={e=>{e.preventDefault();setDragging(false);choose(e.dataTransfer.files);}}>
   <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5"/></svg>
   <span className={styles.dropzoneText}><strong>{file?file.name:"Selecionar CSV ou Excel"}</strong>
    <small id={id+"-hint"}>{file?Math.ceil(file.size/1024)+" KB · Clique ou arraste outro arquivo para trocar":"Clique aqui ou arraste o arquivo para esta área"}</small></span>
  </button>
  {file&&<button className={styles.removeFile} type="button" disabled={disabled} onClick={()=>onSelect(null)}>Remover arquivo</button>}
 </div>;
}
