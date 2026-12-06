"use client";
import { useRef,useState,type FormEvent } from "react";
import { captureProtectAttribution } from "@/src/components/analytics/protect-attribution";
import { measurementChoice } from "@/src/lib/measurement-consent";
import { measureMetaAdsProtectDownloadOnce } from "@/src/lib/meta-ads";

function downloadAttribution(allow:boolean) {
  if(!allow) return {consent:"denied"};
  if(measurementChoice()==="granted") return captureProtectAttribution();
  // Explicit permission for server measurement does not grant browser cookies.
  const query=new URLSearchParams(window.location.search);
  const a:Record<string,string>={consent:"granted"};
  for(const key of ["utm_source","utm_medium","utm_campaign","utm_content","utm_term","fbclid"]){
    const value=query.get(key);
    if(value&&value.length<=(key==="fbclid"?512:160)&&(key!=="fbclid"||/^[A-Za-z0-9_-]+$/.test(value))) a[key]=value;
  }
  if(a.fbclid) a.fbc="fb.1."+Date.now()+"."+a.fbclid;
  return a;
}

export function ProtectDownloadButton({className,label="Baixar grátis"}:{className:string;label?:string}){
  const dialog=useRef<HTMLDialogElement>(null);
  const id=useRef<string|null>(null);
  const [allow,setAllow]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState("");
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(busy)return;
    setError("");setBusy(true);
    try{
      const email=String(new FormData(event.currentTarget).get("email")||"").trim();
      id.current??=crypto.randomUUID();
      const res=await fetch("/api/protect/download",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:id.current,email,attribution:downloadAttribution(allow)})});
      const result=await res.json();
      if(!res.ok||typeof result.eventId!=="string"||result.downloadPath!=="/api/protect/download?ticket="+id.current)throw new Error("download_unavailable");
      if(allow) measureMetaAdsProtectDownloadOnce(id.current);
      setDone(result.downloadPath);
      window.location.assign(result.downloadPath);
    }catch{
      setError("Não foi possível preparar o download. Confira o e-mail e tente novamente.");
    }finally{setBusy(false);}
  }
  function open(){
    setAllow(measurementChoice()==="granted");setError("");setDone("");id.current=null;dialog.current?.showModal();
  }
  return <>
    <button type="button" className={className} onClick={open}>{label}</button>
    <dialog ref={dialog} aria-label="Baixar MonitorIA Protect" style={{width:"min(420px,calc(100% - 32px))",padding:24,borderRadius:18,border:"1px solid #94a3b8",background:"#101d2c",color:"#fff"}}>
      <form onSubmit={submit} style={{display:"grid",gap:16}}>
        <div style={{display:"flex",justifyContent:"space-between",gap:12,alignItems:"center"}}><h2 style={{margin:0,fontSize:22}}>Baixar grátis</h2><button type="button" aria-label="Fechar" disabled={busy} onClick={()=>dialog.current?.close()} style={{background:"transparent",color:"inherit",fontSize:24,border:0}}>×</button></div>
        <p style={{margin:0}}>Informe seu e-mail para baixar o instalador Windows. Use o mesmo e-mail ao criar sua conta.</p>
        <label style={{display:"grid",gap:6}}>E-mail<input type="email" name="email" autoComplete="email" required maxLength={254} placeholder="voce@empresa.com.br" onChange={()=>{id.current=null;setDone("");}} disabled={busy} style={{minHeight:44,borderRadius:8,padding:10,color:"#0f172a",background:"#fff"}}/></label>
        <label style={{display:"flex",alignItems:"start",gap:8,fontSize:12,lineHeight:1.5}}><input type="checkbox" checked={allow} disabled={busy} onChange={e=>setAllow(e.target.checked)}/><span>Autorizo a medição do download e do teste pela Meta, inclusive usando meu e-mail em hash. Opcional. <a href="/privacidade" target="_blank" rel="noreferrer">Privacidade</a></span></label>
        <button type="submit" className={className} disabled={busy}>{busy?"Preparando…":"Baixar grátis"}</button>
        {error&&<p role="alert" style={{margin:0}}>{error}</p>}
        {done&&<p role="status" style={{margin:0}}>Download solicitado. <a href={done}>Baixar novamente</a>.</p>}
        <p style={{fontSize:12,margin:0}}>Está no celular? O instalador funciona no Windows. No computador, abra <a href="https://monitoria.cam/protect/start">monitoria.cam/protect/start</a> para criar sua conta e vincular o aplicativo.</p>
      </form>
    </dialog>
  </>;
}
