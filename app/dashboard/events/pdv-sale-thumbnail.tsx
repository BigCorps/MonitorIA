"use client";

import {useEffect,useState} from "react";
import {pdvDisplayAspect,type PdvMediaGeometry} from "@/src/pdv-legal/media-geometry";
import styles from "./events.module.css";

export function PdvSaleThumbnail({src,videoReady=false,mediaGeometry}:{src:string|null;videoReady?:boolean;mediaGeometry?:PdvMediaGeometry}){
 const [failed,setFailed]=useState(false);
 const [ratio,setRatio]=useState<number|undefined>();
 useEffect(()=>{setFailed(false);setRatio(undefined);},[src]);
 return <div className={styles.thumbnail}>
   {src&&!failed?(
     <img src={src} alt="Primeira imagem registrada pela câmera no horário da venda" loading="lazy" onLoad={event=>setRatio(pdvDisplayAspect(mediaGeometry,event.currentTarget.naturalWidth,event.currentTarget.naturalHeight))} style={ratio?{inset:"auto",left:"0",top:"50%",height:"auto",aspectRatio:ratio,objectFit:"fill",transform:"translateY(-50%)"}:undefined} onError={()=>setFailed(true)}/>
   ):(
     <div className={styles.pdvImageUnavailable}>{videoReady?"Vídeo disponível · preparando imagens":"Imagem da câmera ainda não disponível"}</div>
   )}
   <span>Venda do caixa</span>
 </div>;
}
