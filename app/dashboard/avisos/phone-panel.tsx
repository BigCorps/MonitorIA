"use client";
import { useEffect,useState } from "react";
import styles from "./avisos.module.css";

type Channel="sms"|"whatsapp";
type Active={channel:Channel;phone:string;verifiedAt:string};
type Api={ok?:boolean;available?:boolean;active?:Active[];challengeId?:string;delivery?:"accepted"|"rejected"|"unconfirmed";error?:string};
export function AvisosPhonePanel({protectChannels}:{protectChannels?:Channel[]}={}){
 const [available,setAvailable]=useState(false);
 const [active,setActive]=useState<Active[]>([]);
 const [phone,setPhone]=useState("");
 const [sms,setSms]=useState(false),[whatsapp,setWhatsapp]=useState(false);
 const [code,setCode]=useState(""),[challengeId,setChallengeId]=useState<string|null>(null);
 const [busy,setBusy]=useState(false),[ready,setReady]=useState(false);
 const [message,setMessage]=useState("");
 async function refresh(){
  try{
   const response=await fetch("/api/avisos/phone",{cache:"no-store",credentials:"same-origin"});
   const data=await response.json() as Api;
   if(response.ok&&data.ok){setAvailable(data.available===true);setActive(data.active??[]);}
  }catch{/* Keep previously confirmed states until the next refresh. */}
  finally{setReady(true);}
 }
 useEffect(()=>{void refresh();},[]);
 const authorizedSms=active.some(item=>item.channel==="sms");
 const authorizedWhatsapp=active.some(item=>item.channel==="whatsapp");
 const showSms=!protectChannels||protectChannels.includes("sms");
 const showWhatsapp=!protectChannels||protectChannels.includes("whatsapp");
 const fullyAuthorized=(!showSms||authorizedSms)&&(!showWhatsapp||authorizedWhatsapp);
 const request=async(body:Record<string,unknown>):Promise<Api>=>{
  const response=await fetch("/api/avisos/phone",{
   method:"POST",headers:{"Content-Type":"application/json"},
   credentials:"same-origin",cache:"no-store",body:JSON.stringify(body),
  });
  const data=await response.json() as Api;
  if(response.ok&&data.ok)return data;
  if(data.error==="rate_limited")throw Error("Muitas solicitações. Aguarde antes de solicitar outro código.");
  if(data.error==="phone_invalid")throw Error("Confira seu número com DDD.");
  if(data.error==="phone_already_registered")throw Error("Seu login já tem outro número confirmado. Desative os canais atuais para trocar de celular.");
  if(data.error==="phone_already_authorized")throw Error("Esse canal já está autorizado para seu login.");
  if(data.error==="otp_invalid")throw Error("Código incorreto ou expirado. Confira o SMS recebido.");
  throw Error("Não foi possível concluir agora. Tente novamente mais tarde.");
 };
 async function begin(event:React.FormEvent){
  event.preventDefault();if(busy||!available||fullyAuthorized||(!sms&&!whatsapp)||
   (sms&&authorizedSms)||(whatsapp&&authorizedWhatsapp))return;
  setBusy(true);setMessage("");
  try{
   const data=await request({action:"start",phone,channels:[...(sms?["sms"]:[]),...(whatsapp?["whatsapp"]:[])]});
   setCode("");
   if(data.delivery==="rejected"){
    setChallengeId(null);
    setMessage("A operadora não aceitou o envio deste código. Aguarde antes de tentar novamente.");
   }else{
    setChallengeId(data.challengeId??null);
    setMessage(data.delivery==="accepted"
     ?"O serviço aceitou o envio do SMS. Informe o código quando recebê-lo."
     :"Não foi possível confirmar o envio do SMS. Se o código chegar, informe-o abaixo. Não solicite outro imediatamente.");
   }
  }catch(error){setMessage(error instanceof Error?error.message:"Tente novamente mais tarde.");}
  finally{setBusy(false);}
 }
 async function verify(event:React.FormEvent){
  event.preventDefault();if(!challengeId||busy)return;
  setBusy(true);setMessage("");
  try{
   await request({action:"verify",challengeId,code});
   setChallengeId(null);setCode("");setPhone("");setSms(false);setWhatsapp(false);setMessage(protectChannels ? "Celular confirmado. Agora ative o canal para este estabelecimento." : "Celular confirmado. Seus canais foram autorizados para quando os avisos forem liberados.");
   await refresh();
  }catch(error){setMessage(error instanceof Error?error.message:"Tente novamente mais tarde.");}
  finally{setBusy(false);}
 }
 async function revoke(channel:Channel){
  if(busy)return;setBusy(true);setMessage("");
  try{await request({action:"revoke",channel});await refresh();setMessage("Autorização desativada.");}
  catch(error){setMessage(error instanceof Error?error.message:"Tente novamente mais tarde.");}
  finally{setBusy(false);}
 }
 if(!ready || (!available && active.length===0 && !protectChannels))return null;
 return <section className={styles.card} aria-labelledby="avisos-phone-title">
  <span className={styles.eyebrow}>NO SEU CELULAR</span>
  <h2 id="avisos-phone-title">{protectChannels && !showWhatsapp ? "SMS" : protectChannels && !showSms ? "WhatsApp" : "SMS e WhatsApp"}</h2>
  <p>Confirme seu número para receber avisos nestes canais quando o serviço estiver disponível. Você pode desativar a qualquer momento.</p>
  {active.filter(item=>!protectChannels||protectChannels.includes(item.channel)).map(item=><div className={styles.status} key={item.channel}>
   {item.channel==="sms"?"SMS":"WhatsApp"} autorizado · {item.phone}
   {!protectChannels && <div className={styles.actions}><button type="button" className={styles.secondary} disabled={busy}
     onClick={()=>void revoke(item.channel)}>Desativar {item.channel==="sms"?"SMS":"WhatsApp"}</button></div>}
  </div>)}
  {available&&!challengeId&&!fullyAuthorized?<form onSubmit={e=>void begin(e)}>
   {active.length>0?<p className={styles.hint}>Seu login já tem um celular confirmado. Para autorizar o canal restante, informe o mesmo número. Para trocar de número, desative primeiro as autorizações existentes.</p>:null}
   <label className={styles.field}><span>Seu celular com DDD</span>
    <input type="tel" autoComplete="tel" inputMode="tel" value={phone} onChange={e=>setPhone(e.target.value)}
      placeholder="(11) 99999-9999 ou +55 11 99999-9999" maxLength={32} required/>
   </label>
   <div className={styles.channels} role="group" aria-label="Canais autorizados">
    {showSms&&!authorizedSms?<label><input type="checkbox" checked={sms} onChange={e=>setSms(e.target.checked)}/> Autorizo avisos por SMS</label>:null}
    {showWhatsapp&&!authorizedWhatsapp?<label><input type="checkbox" checked={whatsapp} onChange={e=>setWhatsapp(e.target.checked)}/> Autorizo avisos por WhatsApp</label>:null}
   </div>
   <p className={styles.hint}>Enviaremos um código de confirmação por SMS. Avisos pagos usarão um crédito por mensagem aceita pelo serviço. Confirmar o número não ativa cobranças.</p>
   <div className={styles.actions}><button type="submit" disabled={busy||fullyAuthorized||(!sms&&!whatsapp)||(sms&&authorizedSms)||(whatsapp&&authorizedWhatsapp)}>
    {busy?"Aguarde…":"Enviar código de confirmação"}</button></div>
  </form>:null}
  {available&&challengeId&&!fullyAuthorized?<form onSubmit={e=>void verify(e)}>
   <label className={styles.field}><span>Código de 6 dígitos recebido por SMS</span>
    <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
      value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,"").slice(0,6))} required/>
   </label>
   <div className={styles.actions}>
    <button type="submit" disabled={busy||code.length!==6}>{busy?"Conferindo…":"Confirmar celular"}</button>
    <button type="button" className={styles.secondary} disabled={busy} onClick={()=>setChallengeId(null)}>Cancelar</button>
   </div>
  </form>:null}
  {!available?<p className={styles.hint}>A confirmação por SMS estará disponível em breve. As notificações neste aparelho continuam independentes.</p>:null}
  {message?<p role="status" className={styles.status}>{message}</p>:null}
 </section>;
}
