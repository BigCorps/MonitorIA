"use client";
import {useEffect,useRef,useState,type FormEvent} from "react";
import {questions,classifyLead,qualificationMessage,type Answers,type AnswerKey} from "@/src/lib/marketing-qualification";
import {trackEvent,trackEventOnce,ANALYTICS_CONSENT_STORAGE_KEY} from "@/src/lib/analytics";
import {measureMetaAdsLeadOnce} from "@/src/lib/meta-ads";
import styles from "./compatibility.module.css";
import {appConfig} from "@/src/lib/app-config";

type SubmissionResult={grade:"hot"|"vip"|"warm"|"review";next:"trial"|"vip"|"technical";reason:string;compatibility:"likely"|"needs_review"};
type Confirmed={preview:boolean;saved:boolean;pending?:boolean;result:SubmissionResult;leadId?:string};

export function QualificationQuiz(){
 const [step,setStep]=useState(0);
 const [answers,setAnswers]=useState<Partial<Answers>>({});
 const [lead,setLead]=useState({leadName:"",companyName:"",email:"",whatsapp:""});
 const [consent,setConsent]=useState(false);
 const [marketing,setMarketing]=useState(false);
 const [website,setWebsite]=useState("");
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [confirmed,setConfirmed]=useState<Confirmed|null>(null);
 const startedAt=useRef(0);
 const submissionId=useRef<string|null>(null);
 useEffect(()=>{startedAt.current=Date.now();},[]);
 const current=questions[step];
 const full=step===questions.length;
 const complete=questions.every(q=>q.key in answers);
 const choose=(key:AnswerKey,value:string)=>{
  setAnswers(previous=>({...previous,[key]:value}));setError("");
 };
 const next=()=>{
  if(!current||!answers[current.key])return;
  if(step===0)trackEvent("qualification_started",{source:"growx_landing"});
  setStep(previous=>Math.min(questions.length,previous+1));
 };
 const back=()=>{setError("");setStep(previous=>Math.max(0,previous-1));};
 const submit=async(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  if(!complete||!consent||busy)return;
  setBusy(true);setError("");
  try{
   if(!submissionId.current)submissionId.current=crypto.randomUUID();
   const acquisition=Object.fromEntries(["utm_source","utm_medium","utm_campaign","utm_content"]
    .map(key=>[key,(new URLSearchParams(window.location.search).get(key)||"").slice(0,160)]));
   const measurementConsent = localStorage.getItem(ANALYTICS_CONSENT_STORAGE_KEY) === "granted";
   const getCookie = (name:string) => document.cookie.split("; ")
     .find(entry=>entry.startsWith(name+"="))?.split("=").slice(1).join("=") || "";
   const clickId = new URLSearchParams(window.location.search).get("fbclid") || "";
   const fbp = measurementConsent ? getCookie("_fbp").slice(0,250) : "";
   const fbc = measurementConsent
     ? (getCookie("_fbc") || (clickId ? `fb.1.${Date.now()}.${clickId}` : "")).slice(0,250) : "";
   const response=await fetch("/api/compatibilidade",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({submissionId:submissionId.current,answers, ...lead,
     contactConsent:consent,marketingOptin:marketing,measurementConsent,website,startedAt:startedAt.current,
     acquisition:{...acquisition,fbp,fbc,referrer:document.referrer.slice(0,500)}}),
   });
   const data=await response.json();
   if(!response.ok||!data.ok)throw new Error(data.error||"Não foi possível enviar agora.");
   const output=data as Confirmed;
   setConfirmed(output);
   if(output.saved&&!output.preview&&output.leadId){
    trackEventOnce("qualificacao:"+output.leadId,"qualification_lead_created",{
     product:"monitoria",source:"growx_landing",grade:output.result.grade,
    });
    measureMetaAdsLeadOnce(output.leadId);
   }
  }catch(reason){setError(reason instanceof Error?reason.message:"Tente novamente em instantes.");}
  finally{setBusy(false);}
 };
 const fallbackWhatsApp = appConfig.whatsappUrl.split("?")[0] + "?text=" + encodeURIComponent([
 "Olá! Quero ajuda com a pré-qualificação da MonitorIA.",
 "Nome: " + lead.leadName,
 "Empresa/local: " + lead.companyName,
 "E-mail: " + lead.email,
 "WhatsApp: " + lead.whatsapp,
 ...questions.map(q=>q.title + " " + (q.options.find(option=>option[0]===answers[q.key])?.[1]||"Não informado")),
 ].join("\n"));
 const [grade,setGrade]=useState<SubmissionResult|null>(null);
 useEffect(()=>{setGrade(complete?classifyLead(answers as Answers):null);},[answers,complete]);
 return (
  <div className={styles.quizCard} id="verificacao">
   <div className={styles.quizHead}>
    <div><span className={styles.eyebrow}>DIAGNÓSTICO GRATUITO</span><h2>Veja se suas câmeras são compatíveis</h2></div>
    <span className={styles.quick}>~2 minutos</span>
   </div>
   {confirmed?(
    <div className={styles.result} role="status">
     {confirmed.preview?<p className={styles.previewBadge}>PRÉVIA DE TESTE — dados não gravados nem enviados ao comercial</p>:confirmed.pending?<p className={styles.previewBadge}>Avaliação concluída, mas os dados ainda NÃO foram enviados. Para receber atendimento, envie seu resumo pelo WhatsApp abaixo.</p>:<p className={styles.savedBadge}>Avaliação registrada com sucesso</p>}
     <span className={styles.successIcon} aria-hidden="true">✓</span>
     <h3>{qualificationMessage(confirmed.result.grade)}</h3>
     <p>{confirmed.result.reason}</p>
     {confirmed.result.compatibility==="likely"?<p className={styles.small}>Indicação preliminar: a conexão real depende do modelo da câmera, da fonte de vídeo e do computador.</p>:null}
     <div className={styles.resultActions}>
      {confirmed.pending?<a className={styles.primaryButton} href={fallbackWhatsApp} target="_blank" rel="noopener noreferrer">Enviar meu diagnóstico pelo WhatsApp</a>:null}
      {confirmed.result.next==="trial"?(
       <a className={styles.primaryButton} href="/login?criar=1">Começar meu teste grátis</a>
      ):confirmed.result.next==="vip"?(
       <a className={styles.primaryButton} href="/vip/landing#contato">Solicitar demonstração VIP</a>
      ):(
       <a className={styles.primaryButton} href="https://wa.me/5511926828418?text=Ola%21%20Preciso%20de%20ajuda%20para%20verificar%20as%20cameras%20do%20MonitorIA." target="_blank" rel="noopener noreferrer">Avaliar com um especialista</a>
      )}
      <button className={styles.secondaryButton} type="button" onClick={()=>{
       setConfirmed(null);setStep(0);setAnswers({});setError("");setGrade(null);submissionId.current=null;startedAt.current=Date.now();
      }}>Fazer outra verificação</button>
     </div>
    </div>
   ):(
    <>
     <div className={styles.progressLabels}><span>{full?"Última etapa":"Pergunta "+(step+1)+" de 7"}</span><span>{Math.round(step/7*100)}%</span></div>
     <div className={styles.progress}><span style={{width:(step/7*100)+"%"}} /></div>
     {!full&&current?(
      <div className={styles.questionBlock}>
       <h3>{current.title}</h3>
       <div className={styles.optionGrid} role="radiogroup" aria-label={current.title}>
        {current.options.map(option=>(
         <button type="button" role="radio" aria-checked={answers[current.key]===option[0]}
          className={[styles.option,answers[current.key]===option[0]?styles.selected:""].filter(Boolean).join(" ")}
          key={option[0]} onClick={()=>choose(current.key,option[0])}>
          <span className={styles.radio} aria-hidden="true"/>{option[1]}
         </button>
        ))}
       </div>
       <div className={styles.navActions}>
        {step>0?<button className={styles.secondaryButton} type="button" onClick={back}>Voltar</button>:<span/>}
        <button className={styles.primaryButton} type="button" onClick={next} disabled={!answers[current.key]}>Continuar →</button>
       </div>
      </div>
     ):(
      <form onSubmit={submit} className={styles.form}>
       <h3>Receba o resultado e saiba como começar</h3>
       {grade?<p className={styles.provisional}>Já identificamos o próximo passo ideal para você. Falta apenas informar como podemos entrar em contato.</p>:null}
       <div className={styles.twoFields}>
        <label>Seu nome<input required minLength={2} maxLength={120} autoComplete="name" value={lead.leadName} onChange={event=>setLead({...lead,leadName:event.target.value})} placeholder="Seu nome"/></label>
        <label>Empresa ou local<input required minLength={2} maxLength={160} autoComplete="organization" value={lead.companyName} onChange={event=>setLead({...lead,companyName:event.target.value})} placeholder="Nome da empresa ou local"/></label>
        <label>E-mail<input required type="email" maxLength={254} autoComplete="email" value={lead.email} onChange={event=>setLead({...lead,email:event.target.value})} placeholder="voce@empresa.com.br"/></label>
        <label>WhatsApp com DDD<input required type="tel" minLength={10} maxLength={40} autoComplete="tel" value={lead.whatsapp} onChange={event=>setLead({...lead,whatsapp:event.target.value})} placeholder="(11) 99999-9999"/></label>
       </div>
       <div className={styles.honeypot} aria-hidden="true"><label>Deixe este campo vazio<input tabIndex={-1} autoComplete="off" value={website} onChange={e=>setWebsite(e.target.value)}/></label></div>
       <label className={styles.checkRow}><input required type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/><span>Autorizo o contato sobre esta avaliação. Li a <a href="/privacidade" target="_blank" rel="noopener noreferrer">Política de Privacidade</a>.</span></label>
       <label className={styles.checkRow}><input type="checkbox" checked={marketing} onChange={e=>setMarketing(e.target.checked)}/><span>Também quero receber novidades e conteúdos da MonitorIA (opcional).</span></label>
       {error?<p className={styles.error} role="alert">{error}</p>:null}
       <div className={styles.navActions}>
        <button className={styles.secondaryButton} type="button" onClick={back} disabled={busy}>Voltar</button>
        <button className={styles.primaryButton} type="submit" disabled={busy||!consent}>{busy?"Conferindo...":"Ver meu resultado →"}</button>
       </div>
       <p className={styles.small}>Sem cartão e sem início automático do teste. Não podemos confirmar compatibilidade sem verificar o equipamento.</p>
      </form>
     )}
    </>
   )}
  </div>
 );
}
