import test from "node:test";
import assert from "node:assert/strict";
import {normalizeOniiDailyRows} from "../src/pdv/onii-daily-snapshot";
import {matchOniiPreservedEvidence,type OniiEvidenceGrant,type TerminalEvent} from "../src/pdv/onii-preserved-evidence";
const id=(n:number)=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras","Qtd","Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção"];
const scope={organizationId:id(1),moduleId:id(2),branchCode:"A",terminalId:"1",exportStore:"Loja A",headers};
const row=(key="A",time="2026-12-17 16:38:48.152",state="Sucesso")=>[time,key,state,"Loja A","Produto","001","1","2","2","2","2","0","2","pix","0","",""];
const snap=(...rows:string[][])=>normalizeOniiDailyRows([headers,...rows],scope);
const grant:OniiEvidenceGrant={...scope,siteId:id(3),cameraId:id(4),profileId:id(5),zoneId:id(6),startsAt:"2026-12-17T19:26:30Z",endsAt:"2026-12-18T19:26:30Z",currentAuthorized:true,historicalAuthorized:true};
const event:TerminalEvent={id:id(7),organizationId:grant.organizationId,siteId:grant.siteId,cameraId:grant.cameraId,profileId:grant.profileId,startsAt:"2026-12-17T19:37:51.835Z",endsAt:"2026-12-17T19:39:59.710Z",deleted:false,requiresReview:false,
 signals:[{type:"terminal_activity",offsetSeconds:60.06,confidence:.76,zoneIds:[grant.zoneId]}],clips:[{id:id(8),organizationId:grant.organizationId,cameraId:grant.cameraId,eventId:id(7),status:"ready",kind:"preserved_clip",capturedAt:"2026-12-17T19:37:51.835Z",expiresAt:"2027-01-16T19:37:51Z",deleted:false,byteSize:10000,sha256:"a".repeat(64)}]};
const now=Date.parse("2026-12-18T11:00:00Z");
test("one exact scoped terminal signal and ready hashed clip is candidate, never proof of payment",()=>{
 const [r]=matchOniiPreservedEvidence(snap(row()),grant,[event],now);
 assert.equal(r.state,"candidate");if(r.state==="candidate"){assert.equal(r.deltaMs,3743);assert.equal(r.clipId,id(8));}
});
test("pre-connection and cancelled transactions never acquire paid evidence",()=>{
 const r=matchOniiPreservedEvidence(snap(row("EARLY","2026-12-17 16:16:59"),row("VOID",undefined,"Cancelada")),grant,[event],now);
 assert.deepEqual(r.map(x=>x.state).sort(),["not_payment","outside_authorized_capture"]);
});
test("scope revocation, wrong organization, camera, profile, zone and expired/unhashed clips fail closed",()=>{
 assert.throws(()=>matchOniiPreservedEvidence(snap(row()),{...grant,currentAuthorized:false},[event],now),/scope_invalid/);
 for(const e of [{...event,organizationId:id(9)},{...event,cameraId:id(9)},{...event,profileId:id(9)},{...event,signals:[{...event.signals[0],zoneIds:[id(9)]}]},{...event,clips:[{...event.clips[0],sha256:null}]},{...event,clips:[{...event.clips[0],expiresAt:"2026-12-18T10:00:00Z"}]}])
  assert.equal(matchOniiPreservedEvidence(snap(row()),grant,[e],now)[0].state,"unavailable");
});
test("two sales or paid plus attempted in same terminal event are ambiguous; overlapping events do not choose nearest",()=>{
 for(const state of ["Sucesso","Cancelada"]){
  const result=matchOniiPreservedEvidence(snap(row(),row("B","2026-12-17 16:38:53",state)),grant,[event],now);
  assert.ok(result.some(x=>x.state==="ambiguous"));assert.ok(result.every(x=>x.state!=="candidate"));
 }
 const second={...event,id:id(10),clips:[{...event.clips[0],id:id(11),eventId:id(10)}]};
 assert.equal(matchOniiPreservedEvidence(snap(row()),grant,[event,second],now)[0].state,"ambiguous");
 assert.equal(matchOniiPreservedEvidence(snap(row()),grant,[event,{...second,clips:[]}],now)[0].state,"ambiguous");
});
test("missing video or signal, wrong historical time and more than one signal fail closed; no nearest fallback",()=>{
 for(const e of [{...event,clips:[]},{...event,signals:[]},{...event,signals:[{...event.signals[0],offsetSeconds:80}]},{...event,signals:[event.signals[0],{...event.signals[0],offsetSeconds:59}]}])
  assert.equal(matchOniiPreservedEvidence(snap(row()),grant,[e],now)[0].state,"unavailable");
 assert.equal(matchOniiPreservedEvidence(snap(row()),{...grant,startsAt:"2026-12-17T19:38:40Z"},[event],now)[0].state,"unavailable");
});
