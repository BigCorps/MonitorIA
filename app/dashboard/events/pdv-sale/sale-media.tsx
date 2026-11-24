"use client";

import {useState} from "react";
import { SpeedControlledVideo } from "@/src/components/video/speed-controlled-video";
import eventStyles from "../[eventId]/event-detail.module.css";
import styles from "./sale-details.module.css";

export type PdvMediaFrame=Readonly<{id:string;url:string;label:string}>;
export type PdvMediaClip=Readonly<{id:string;url:string;downloadUrl:string;label:string}>;

export function PdvSaleMedia({
  images,videos,posterUrl,
}:{
  images:readonly PdvMediaFrame[];
  videos:readonly PdvMediaClip[];
  posterUrl:string|null;
}){
  const [tab,setTab]=useState<"images"|"clip">(images.length?"images":"clip");
  const [durations,setDurations]=useState<Record<string,number>>({});
  const durationLabel=(id:string)=>{
    const duration=durations[id];
    if(!duration||!Number.isFinite(duration))return "";
    const seconds=Math.round(duration),minutes=Math.floor(seconds/60);
    return minutes?minutes+" min"+(seconds%60?" "+(seconds%60)+" s":""):seconds+" s";
  };
  return <div>
    <div className={eventStyles.mediaTabs} role="tablist" aria-label="Imagens e vídeo do atendimento">
      <button type="button" role="tab" aria-selected={tab==="images"}
        className={tab==="images"?eventStyles.mediaTabActive:""}
        disabled={!images.length} onClick={()=>setTab("images")}>
        Imagens ({images.length})
      </button>
      <button type="button" role="tab" aria-selected={tab==="clip"}
        className={tab==="clip"?eventStyles.mediaTabActive:""}
        disabled={!videos.length} onClick={()=>setTab("clip")}>
        ▶ Assistir vídeo{videos.length>1?" ("+videos.length+" trechos)":""}
      </button>
      {videos.length===1?<a href={videos[0]!.downloadUrl} className={styles.downloadLink}>↓ Baixar vídeo</a>:null}
    </div>

    {tab==="clip"&&videos.length?(
      <div className={styles.videoSections}>
        {videos.map((video,index)=><div className={eventStyles.clipPanel} key={video.id}>
          <SpeedControlledVideo controls preload="metadata" playsInline poster={posterUrl??undefined}
            onLoadedMetadata={event=>{
              const seconds=event.currentTarget.duration;
              if(Number.isFinite(seconds)&&seconds>0)
                setDurations(previous=>({...previous,[video.id]:seconds}));
            }}>
            <source src={video.url} type="video/mp4"/>
            Seu navegador não conseguiu reproduzir este vídeo.
          </SpeedControlledVideo>
          <div className={eventStyles.clipMeta}>
            <strong>{video.label}</strong>
            <span>Sem áudio{durationLabel(video.id)?" · "+durationLabel(video.id):""}</span>
            {videos.length>1?<a href={video.downloadUrl} className={styles.videoDownload}>↓ Baixar trecho {index+1}</a>:null}
          </div>
        </div>)}
      </div>
    ):images.length?(
      <div className={eventStyles.frames}>
        {images.map((frame,index)=><figure key={frame.id}>
          <a href={frame.url} target="_blank" rel="noreferrer" title={"Abrir imagem: "+frame.label}>
            <img loading={index===0?"eager":"lazy"} src={frame.url}
              alt={"Registro da câmera no "+frame.label.toLowerCase()+" do atendimento"}/>
          </a>
          <figcaption>
            <strong>{frame.label}</strong>
            <span>Imagem da câmera</span>
          </figcaption>
        </figure>)}
      </div>
    ):(
      <div className={eventStyles.evidenceNotice}>
        As imagens deste atendimento ainda não estão disponíveis. O registro da venda foi preservado.
      </div>
    )}
  </div>;
}
