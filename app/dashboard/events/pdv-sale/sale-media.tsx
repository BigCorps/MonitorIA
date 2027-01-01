"use client";

import {useState} from "react";
import {pdvDisplayAspect,type PdvMediaGeometry} from "@/src/pdv-legal/media-geometry";
import { SpeedControlledVideo } from "@/src/components/video/speed-controlled-video";
import eventStyles from "../[eventId]/event-detail.module.css";
import styles from "./sale-details.module.css";

export type PdvMediaFrame=Readonly<{id:string;url:string;label:string}>;
export type PdvMediaClip=Readonly<{id:string;url:string;downloadUrl?:string;label:string;onDemand?:boolean;angle?:"Geral"|"Caixa"}>;

export function PdvSaleMedia({
  images,videos:primary,posterUrl,mediaGeometry,period=false,alternatives=[],
}:{
  images:readonly PdvMediaFrame[];
  videos:readonly PdvMediaClip[];
  alternatives?:readonly PdvMediaClip[];
  posterUrl:string|null;
  mediaGeometry?:PdvMediaGeometry;
  period?:boolean;
}){
  const [tab,setTab]=useState<"images"|"clip">(images.length?"images":"clip");
  const [selectedCamera,setSelectedCamera]=useState<string|null>(null);
  const [errors,setErrors]=useState<Record<string,boolean>>({});
  // Keep each working source. On a player error, only replace that angle
  // with authorized clips inside the current part, never another camera.
  const videos=period&&alternatives.length?primary.flatMap(video=>{
    if(!errors[video.id])return [video];
    const angle=video.id==="geral"?"Geral":video.id==="caixa"?"Caixa":null;
    const same=alternatives.filter(v=>angle&&v.angle===angle);
    return same.length?same:[video];
  }):primary;
  const fragments=period&&videos.some(v=>v.angle);
  const switchCameras=period&&(videos.length>2||fragments&&videos.length===2&&videos[0].angle===videos[1].angle);
  const activeCamera=videos.find(video=>video.id===selectedCamera)??videos[0];
  const visibleVideos=switchCameras&&activeCamera?[activeCamera]:videos;
  const [ratios,setRatios]=useState<Record<string,number|undefined>>({});
  const rememberRatio=(id:string,w:number,h:number)=>setRatios(previous=>({...previous,[id]:pdvDisplayAspect(mediaGeometry,w,h)}));
  const [durations,setDurations]=useState<Record<string,number>>({});
  const durationLabel=(id:string)=>{
    const duration=durations[id];
    if(!duration||!Number.isFinite(duration))return "";
    const seconds=Math.round(duration),minutes=Math.floor(seconds/60);
    return minutes?minutes+" min"+(seconds%60?" "+(seconds%60)+" s":""):seconds+" s";
  };
  return <div>
    <div className={eventStyles.mediaTabs} role="tablist" aria-label={period?"Vídeos do período":"Imagens e vídeo do atendimento"}>
      {!period?<button type="button" role="tab" aria-selected={tab==="images"}
        className={tab==="images"?eventStyles.mediaTabActive:""}
        disabled={!images.length} onClick={()=>setTab("images")}>
        Imagens ({images.length})
      </button>:null}
      <button type="button" role="tab" aria-selected={tab==="clip"}
        className={tab==="clip"?eventStyles.mediaTabActive:""}
        disabled={!videos.length} onClick={()=>setTab("clip")}>
        ▶ Assistir vídeo{videos.length>1?" ("+videos.length+(period&&!fragments?" câmeras)":" trechos)"):""}
      </button>
      {videos.length===1&&videos[0]!.downloadUrl?<a href={videos[0]!.downloadUrl} className={styles.downloadLink}>↓ Baixar vídeo</a>:null}
    </div>

    {tab==="clip"&&videos.length?(
      <div className={styles.videoSections} data-period-layout={period&&visibleVideos.length===2?"pair":undefined}>
        {switchCameras?<div className={eventStyles.mediaTabs} role="group" aria-label={fragments?"Selecionar trecho do período":"Selecionar câmera do período"}>
          {videos.map(video=><button key={video.id} type="button" aria-pressed={activeCamera?.id===video.id}
            className={activeCamera?.id===video.id?eventStyles.mediaTabActive:""} onClick={()=>setSelectedCamera(video.id)}>{video.label}</button>)}
        </div>:null}
        {visibleVideos.map((video,index)=><div className={eventStyles.clipPanel} key={video.id}>
          <SpeedControlledVideo controls preload={video.onDemand?"none":"metadata"} playsInline poster={mediaGeometry||video.onDemand?undefined:posterUrl??undefined}
            className={period?styles.saleVideo+" "+styles.periodVideo:styles.saleVideo}
            style={ratios[video.id]?{aspectRatio:ratios[video.id],objectFit:"fill",width:`min(100%, ${ratios[video.id]!*68}vh, ${ratios[video.id]!*720}px)`,height:"auto",maxHeight:"none",marginInline:"auto"}:undefined}
            onError={period?()=>setErrors(previous=>({...previous,[video.id]:true})):undefined}
            onLoadedMetadata={event=>{
              if(period)setErrors(previous=>({...previous,[video.id]:false}));
              rememberRatio(video.id,event.currentTarget.videoWidth,event.currentTarget.videoHeight);
              const seconds=event.currentTarget.duration;
              if(Number.isFinite(seconds)&&seconds>0)
                setDurations(previous=>({...previous,[video.id]:seconds}));
            }}>
            <source src={video.url} type="video/mp4" onError={period?()=>setErrors(previous=>({...previous,[video.id]:true})):undefined}/>
            Seu navegador não conseguiu reproduzir este vídeo.
          </SpeedControlledVideo>
          {period&&errors[video.id]?<p role="alert">Não foi possível carregar este vídeo. Reabra o período para tentar novamente.</p>:null}
          <div className={eventStyles.clipMeta}>
            <strong>{video.label}</strong>
            <span>Sem áudio{durationLabel(video.id)?" · "+durationLabel(video.id):""}</span>
            {videos.length>1&&video.downloadUrl?<a href={video.downloadUrl} className={styles.videoDownload}>↓ Baixar trecho {index+1}</a>:null}
          </div>
        </div>)}
      </div>
    ):images.length?(
      <div className={eventStyles.frames}>
        {images.map((frame,index)=><figure key={frame.id}>
          <a href={frame.url} target="_blank" rel="noreferrer" title={"Abrir imagem: "+frame.label}>
            <img loading={index===0?"eager":"lazy"} src={frame.url}
              className={styles.saleFrame}
              onLoad={event=>rememberRatio(frame.id,event.currentTarget.naturalWidth,event.currentTarget.naturalHeight)}
              style={ratios[frame.id]?{aspectRatio:ratios[frame.id],objectFit:"fill",height:"auto"}:undefined}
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
