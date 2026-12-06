"use client";
import { useEffect, useRef, useState } from "react";
import { measurementChoice } from "@/src/lib/measurement-consent";
const keys = ["utm_source","utm_medium","utm_campaign","utm_content","utm_term","fbclid"] as const;
const storage = "monitoria_protect_attribution";
let cached: Record<string,string> = {};
function queryValues() {
  const params = new URLSearchParams(window.location.search);
  const values: Record<string,string> = {};
  for (const key of keys) {
    const value = params.get(key);
    if (value && value.length <= (key==="fbclid"?512:160) && (key!=="fbclid" || /^[A-Za-z0-9_-]+$/.test(value))) values[key]=value;
  }
  return values;
}
function cookieValue(name:string) {
  try { return decodeURIComponent(document.cookie.split(";").map(v=>v.trim()).find(v=>v.startsWith(name+"="))?.slice(name.length+1) || ""); } catch { return ""; }
}
export function captureProtectAttribution() {
  const consent = measurementChoice();
  if (consent !== "granted") {
    cached={};
    try { sessionStorage.removeItem(storage); } catch {}
    return {consent: consent || "unset"};
  }
  try {
    const stored = JSON.parse(sessionStorage.getItem(storage) || "{}");
    for (const key of [...keys,"fbc","fbp"]) if (typeof stored?.[key]==="string") cached[key]=stored[key];
  } catch {}
  const query=queryValues();
  if (query.fbclid && query.fbclid!==cached.fbclid) delete cached.fbc;
  cached={...cached,...query};
  const fbp=cookieValue("_fbp"), fbc=cookieValue("_fbc");
  if (fbp) cached.fbp=fbp;
  if (fbc && (!cached.fbclid || fbc.endsWith("."+cached.fbclid))) cached.fbc=fbc;
  if (!cached.fbc && cached.fbclid) cached.fbc="fb.1."+Date.now()+"."+cached.fbclid;
  try { sessionStorage.setItem(storage,JSON.stringify(cached)); } catch {}
  return {...cached,consent};
}
export function ProtectAttributionCapture() {
  useEffect(()=>{
    const capture=()=>{ if (window.location.pathname === "/protect" || window.location.pathname.startsWith("/protect/")) captureProtectAttribution(); };
    capture();
    window.addEventListener("monitoria:measurement-consent",capture);
    return ()=>window.removeEventListener("monitoria:measurement-consent",capture);
  },[]);
  return null;
}
export function ProtectStartLink({label,className}:{label:string;className:string}) {
  const [href,setHref]=useState("/protect/start");
  useEffect(()=>{
    // Carry the incoming same-origin query through the CTA; persist only after consent.
    const q=new URLSearchParams(queryValues()).toString();
    setHref("/protect/start"+(q?"?"+q:""));
    captureProtectAttribution();
  },[]);
  return <a className={className} href={href} onClick={()=>captureProtectAttribution()}>{label}</a>;
}
export function ProtectAttributionFields() {
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    const field=input.current;
    const form=field?.form;
    if (!field || !form) return;
    const update=()=>{field.value=JSON.stringify(captureProtectAttribution());};
    const formData=(e:FormDataEvent)=>{e.formData.set("protect_attribution",JSON.stringify(captureProtectAttribution()));};
    update();
    window.addEventListener("monitoria:measurement-consent",update);
    form.addEventListener("submit",update,true);
    form.addEventListener("formdata",formData);
    return ()=>{window.removeEventListener("monitoria:measurement-consent",update);form.removeEventListener("submit",update,true);form.removeEventListener("formdata",formData);};
  },[]);
  return <input ref={input} type="hidden" name="protect_attribution" defaultValue="{}"/>;
}
