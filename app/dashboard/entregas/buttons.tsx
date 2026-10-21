"use client";
import { useFormStatus } from "react-dom";
export function Submit({children}:{children:React.ReactNode}){
 const {pending}=useFormStatus();
 return <button type="submit" disabled={pending} aria-busy={pending}>{pending?"Salvando…":children}</button>;
}
export function Download({name,text}:{name:string;text:string}){
 return <button type="button" onClick={()=>{const url=URL.createObjectURL(new Blob([text],{type:"text/plain;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=name;a.click();URL.revokeObjectURL(url);}}>Baixar texto editável</button>;
}
export function Print({reportId}:{reportId:string}){return <button type="button" onClick={()=>{
 document.body.dataset.monitoriaPrint="report";
 document.querySelectorAll<HTMLElement>("[data-service-report]").forEach(el=>{el.dataset.printSelected=String(el.dataset.serviceReport===reportId);});
 try{window.print();}finally{delete document.body.dataset.monitoriaPrint;document.querySelectorAll<HTMLElement>("[data-print-selected]").forEach(el=>{delete el.dataset.printSelected;});}
 }}>Imprimir / salvar PDF</button>;}
