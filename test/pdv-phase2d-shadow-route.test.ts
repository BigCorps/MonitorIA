import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomUUID} from "node:crypto";
import {POST} from "../app/api/internal/pdv/phase2d-shadow/route";
import {SHADOW_ORIGIN,SHADOW_PATH} from "../src/pdv-legal/phase2d-shadow-transport";

test("2D real route: disabled and bad signature never instantiate DB or sign storage",async()=>{
 const old={...process.env},original=globalThis.fetch;let fetches=0;
 const request=(origin=SHADOW_ORIGIN)=>new Request(origin+SHADOW_PATH,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"claim",jobId:process.env.MONITORIA_2D_SHADOW_JOB_ID})});
 try{
  globalThis.fetch=async()=>{fetches++;throw Error("should not fetch");};
  process.env.VERCEL_ENV="production";const now=Date.now();
  process.env.MONITORIA_2D_SHADOW_ENABLED="0";
  assert.equal((await POST(request())).status,404);
  Object.assign(process.env,{MONITORIA_2D_SHADOW_ENABLED:"1",MONITORIA_2D_SHADOW_NOT_BEFORE:new Date(now-5000).toISOString(),MONITORIA_2D_SHADOW_UNTIL:new Date(now+600000).toISOString(),MONITORIA_2D_SHADOW_JOB_ID:randomUUID(),MONITORIA_2D_SHADOW_PUBLIC_KEY:generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"der"}).toString("base64")});
  assert.equal((await POST(request())).status,401);
  assert.equal((await POST(request("https://vip.monitoria.cam"))).status,400);
  process.env.VERCEL_ENV="preview";assert.equal((await POST(request())).status,404);
  assert.equal(fetches,0);
 }finally{globalThis.fetch=original;for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old);}
});
