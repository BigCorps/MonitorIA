import test from "node:test";
import assert from "node:assert/strict";
import { signature,verifySignature,directWindow,sendHour,messageFor,permitSchema,privacyKit } from "../src/customer-service/policy";
const now=Date.parse("2026-10-21T15:00:00Z"),secret="s".repeat(48),timestamp=String(now/1000);
const id="11111111-1111-4111-8111-111111111111";
const permit={id,organizationId:id,kind:"payment_today" as const,token:id,phone:"5511969955552",parameters:["Ana","FAT-1","39,90","21/10/2026"],suffix:"dashboard/billing?invoice="+id};
test("purpose-separated HMAC rejects tampering, stale timestamps and missing keys",()=>{
 const body=JSON.stringify({id,organizationId:id});const signed=signature(secret,timestamp,body);
 assert.equal(verifySignature(secret,timestamp,body,signed,now),true);
 assert.equal(verifySignature(secret,timestamp,body+" ",signed,now),false);
 assert.equal(verifySignature(secret,timestamp,body,signed,now+301000),false);
 assert.equal(verifySignature("",timestamp,body,signed,now),false);
});
test("24h window requires real inbound, exact boundary and no future timestamp",()=>{
 assert.equal(directWindow(new Date(now-86400000).toISOString(),now),false);
 assert.equal(directWindow(new Date(now-86399999).toISOString(),now),true);
 assert.equal(directWindow(new Date(now+1).toISOString(),now),false);
 assert.equal(directWindow(null,now),false);
});
test("operational sends use Brasília 10–19, including actual weekend due dates",()=>{
 assert.equal(sendHour(new Date("2026-10-24T12:59:00Z")),false);
 assert.equal(sendHour(new Date("2026-10-24T13:00:00Z")),true);
 assert.equal(sendHour(new Date("2026-10-24T22:00:00Z")),false);
});
test("messages use the approved purpose, correct invoice and no payment automatic debit claim",()=>{
 const direct=messageFor(permit,true) as any;assert.equal(direct.type,"text");assert.match(direct.text.body,/39,90/);assert.match(direct.text.body,/https:\/\/monitoria.cam\/dashboard\/billing\?invoice=/);
 const template=messageFor(permit,false) as any;assert.equal(template.template.name,"monitoria_pagamento_hoje_v1");assert.equal(template.template.components[1].parameters[0].text,permit.suffix);
 assert.throws(()=>messageFor({...permit,suffix:"dashboard/entregas?report="+id},false),/destination_mismatch/);
 assert.equal(permitSchema.safeParse({...permit,suffix:"https://evil.example"}).success,false);
 assert.throws(()=>messageFor({...permit,parameters:["Ana"]},false),/parameter_mismatch/);
});
test("LGPD kit includes responsible contact, actual retention and a proposal rather than meeting approval",()=>{
 const docs=privacyKit({controller:"Loja Centro",contact:"privacidade@example.test",purpose:"Proteção das áreas comuns",areas:"Entrada",access:"Gestor autorizado",retention:"Nuvem conforme plano; gravação local por 15 dias"});
 assert.equal(docs.length,3);assert.match(docs[0].text,/privacidade@example.test/);assert.match(docs[2].text,/não constitui ata nem aprovação/);assert.match(docs[0].text,/revisão humana/);
});
