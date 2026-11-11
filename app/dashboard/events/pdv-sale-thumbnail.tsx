"use client";

import {useEffect,useState} from "react";
import styles from "./events.module.css";

export function PdvSaleThumbnail({src}:{src:string|null}){
 const [failed,setFailed]=useState(false);
 useEffect(()=>setFailed(false),[src]);
 return <div className={styles.thumbnail}>
   {src&&!failed?(
     <img src={src} alt="Primeira imagem registrada pela câmera no horário da venda" loading="lazy" onError={()=>setFailed(true)}/>
   ):(
     <div className={styles.pdvImageUnavailable}>Imagem da câmera ainda não disponível</div>
   )}
   <span>Venda do caixa</span>
 </div>;
}
