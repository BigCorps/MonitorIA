"use client";
import {useState,type ReactNode} from "react";
import styles from "./purchase-import.module.css";
export default function IntegrationTabs({connections,imports,canImport}:{connections:ReactNode;imports:ReactNode;canImport:boolean}){
 const [tab,setTab]=useState<"connections"|"imports">("connections");
 const [opened,setOpened]=useState(false);
 const showImports=canImport&&tab==="imports";
 return <>
 <nav className={styles.tabs} aria-label="Seções de integrações">
 <button type="button" aria-current={!showImports?"page":undefined} onClick={()=>setTab("connections")}>Conexões</button>
 <button type="button" disabled={!canImport} title={!canImport?"Disponível com a integração PDV Legal conectada e autorizada":undefined} aria-current={showImports?"page":undefined} onClick={()=>{setOpened(true);setTab("imports");}}>Importações</button>
 </nav>
 <div hidden={showImports}>{connections}</div>
 {canImport&&opened&&<div hidden={!showImports}>{imports}</div>}
 </>;
}
