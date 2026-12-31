"use client";
import {useEffect,useRef,useState} from "react";
import {firstPreviewFragment,PERIOD_PREVIEW_BYTES,validPreviewRange} from "@/src/pdv-legal/period-card-preview";
import {pdvDisplayAspect,type PdvMediaGeometry} from "@/src/pdv-legal/media-geometry";
import styles from "./sessions.module.css";

// Per tab one in-flight preview, only on visible missing thumbnails. No clip
// playback or full-file fallback, no persistent cache, retry or public URL.
let pending=Promise.resolve();
function drawFrame(fragment:Uint8Array,canvas:HTMLCanvasElement,signal:AbortSignal,geometry?:PdvMediaGeometry){
 return new Promise<boolean>(resolve=>{
  if(signal.aborted){resolve(false);return;}
  const bytes=new Uint8Array(fragment),url=URL.createObjectURL(new Blob([bytes],{type:"video/mp4"}));
  const video=document.createElement("video");
  let finished=false;
  const done=(ok:boolean)=>{
   if(finished)return;finished=true;
   signal.removeEventListener("abort",abort);
   video.onloadeddata=null;video.onerror=null;video.removeAttribute("src");video.load();
   URL.revokeObjectURL(url);resolve(ok);
  };
  const abort=()=>done(false);
  signal.addEventListener("abort",abort,{once:true});
  video.muted=true;video.preload="auto";video.playsInline=true;
  video.onerror=()=>done(false);
  video.onloadeddata=()=>{
   if(signal.aborted||!video.videoWidth||!video.videoHeight){done(false);return;}
   try{
    const aspect=pdvDisplayAspect(geometry,video.videoWidth,video.videoHeight)??video.videoWidth/video.videoHeight;
    canvas.width=320;canvas.height=Math.max(1,Math.round(320/aspect));
    const context=canvas.getContext("2d");if(!context){done(false);return;}
    context.drawImage(video,0,0,canvas.width,canvas.height);done(true);
   }catch{done(false);}
  };
  video.src=url;video.load();
 });
}
export function PeriodClipThumbnail({src,label,geometry}:{src:string;label:string;geometry?:PdvMediaGeometry}){
 const holder=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null);
 const [state,setState]=useState<"waiting"|"ready"|"missing">("waiting");
 useEffect(()=>{
  setState("waiting");
  const controller=new AbortController();let started=false,disposed=false;
  const run=()=>{
   if(started)return;started=true;watch?.disconnect();
   pending=pending.catch(()=>{}).then(async()=>{
    const target=canvas.current;
    if(controller.signal.aborted||!target)return;
    const timeout=setTimeout(()=>controller.abort(),15000);
    try{
     // Strict same-origin path; the existing media handler rechecks all
     // session/camera, revision and retention authorization on this range.
     if(!/^\/api\/pdv\/rubi-session\/[a-f0-9-]{36}\/[a-f0-9]{64}\/(ordinary|onii)$/.test(src))throw Error("preview_path");
     const res=await fetch(src,{method:"GET",credentials:"same-origin",redirect:"error",cache:"no-store",
      headers:{Range:"bytes=0-"+(PERIOD_PREVIEW_BYTES-1)},signal:controller.signal});
     const count=validPreviewRange(res.status,res.headers.get("content-type"),res.headers.get("content-range"),res.headers.get("content-length"));
     if(!count||!res.body){await res.body?.cancel();throw Error("preview_range");}
     // Cap bytes even if an intermediary disagrees with Content-Length.
     const read=res.body.getReader(),bytes=new Uint8Array(count);let used=0;
     try{for(;;){const {done,value}=await read.read();if(done)break;if(used+value.length>count)throw Error("preview_size");bytes.set(value,used);used+=value.length;}}
     finally{await read.cancel().catch(()=>{});read.releaseLock();}
     const fragment=used===count?firstPreviewFragment(bytes):null;
     const ok=!!fragment&&await drawFrame(fragment,target,controller.signal,geometry);
     if(!disposed)setState(ok&&!controller.signal.aborted?"ready":"missing");
    }catch{if(!disposed)setState("missing");}finally{clearTimeout(timeout);}
   });
  };
  const watch=typeof IntersectionObserver==="undefined"?null:new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))run();},{rootMargin:"60px"});
  if(holder.current&&watch)watch.observe(holder.current);else run();
  return()=>{disposed=true;watch?.disconnect();controller.abort();};
 },[src,geometry]);
 return <div ref={holder} className={styles.periodClipFrame}>
  <canvas ref={canvas} role="img" aria-label={label} hidden={state!=="ready"}/>
  {state!=="ready"?<span>{state==="waiting"?"Carregando imagem…":"Imagem não disponível"}</span>:null}
 </div>;
}
