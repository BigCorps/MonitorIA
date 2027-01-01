import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {PartLinks,PeriodParts} from "../app/dashboard/sessions/[sessionId]/period-parts";
import {periodHref,periodSelection} from "../src/pdv-legal/rubi-daily-review";
import {currentPart,readPartIndex} from "../src/pdv-legal/rubi-period-map";
import {periodPart,periodReviewKey,type PeriodReviewAnchor} from "../src/pdv-legal/rubi-period-review";

const keys=generateKeyPairSync("ed25519");
const spki=keys.publicKey.export({type:"spki",format:"der"});
const scope="1".repeat(64),fromMs=Date.parse("2026-12-31T23:58:40-03:00");
const parent={id:"synthetic",lookup:"2".repeat(64),revision:"3".repeat(64),fromMs,toMs:fromMs+540001};
const now=fromMs+86400000,signal=new AbortController().signal;
const part=(index:number)=>periodPart(parent,index)!;
const key=(index:number)=>periodReviewKey(scope,part(index));
const cursor={number:1,count:3,startMs:part(0).fromMs,endMs:part(0).toMs};
const yes=async()=>true;
function signed(a:PeriodReviewAnchor){
 const body=JSON.stringify({subject:"period_review",scopeDigest:scope,lookup:a.lookup,periodRevision:a.revision,
  fromMs:a.fromMs,toMs:a.toMs,slot:{visitRef:"4".repeat(64),viewVersion:"5".repeat(64)},authorityRevision:"6".repeat(64),
  issuedAtMs:now-1000,untilMs:fromMs+7*86400000});
 return {etag:"test",body:JSON.stringify({body,signature:sign(null,Buffer.from("rubi-period-review-v1\0"+scope+"\0"+body),keys.privateKey).toString("hex")})};
}
test("shows each authoritative half-open interval and distinguishes absence from read failure",async()=>{
 const seen:string[]=[];
 const result=await readPartIndex(parent,1,scope,spki,{async read(k){
  seen.push(k);
  if(k===key(0))return signed(part(0));
  if(k===key(1))return null;
  throw Error("transport");
 }},signal,yes,()=>now);
 assert.ok(result);
 assert.deepEqual(seen,[key(0),key(1),key(2)]);
 assert.deepEqual(result.rows.map(r=>r.state),["registered","missing","unknown"]);
 assert.deepEqual(result.rows.map(r=>[r.startMs,r.endMs]),[0,1,2].map(i=>[part(i).fromMs,part(i).toMs]));
 assert.doesNotMatch(JSON.stringify(result),/lookup|revision|camera|scope|visitRef|etag|visitas|https/i);
});
test("foreign part, invalid signature, expired or stale revision cannot become a registered pair",async()=>{
 const result=await readPartIndex(parent,1,scope,spki,{async read(k){
  if(k===key(0))return signed(part(1));
  if(k===key(1))return {body:"{}",etag:"bad"};
  return signed({...part(2),revision:"9".repeat(64)});
 }},signal,yes,()=>now);
 assert.deepEqual(result?.rows.map(r=>r.state),["unknown","unknown","unknown"]);
 const expired=await readPartIndex(parent,1,scope,spki,{read:async()=>signed(part(0))},signal,yes,()=>fromMs+7*86400000);
 assert.equal(expired?.rows[0].state,"unknown");
});
test("lost access, changed parent or aborted lookup withholds every row",async()=>{
 const store={read:async()=>null};
 for(const check of [async()=>false,async()=>{throw Error("access");}]){
  assert.equal(await readPartIndex(parent,1,scope,spki,store,signal,check),null);
 }
 assert.equal(await readPartIndex(parent,1,scope,spki,store,AbortSignal.abort(),yes),null);
 assert.equal(await readPartIndex(parent,1,scope,spki,{read:async()=>{throw Error("offline");}},signal,yes),null);
 assert.equal(currentPart(parent,cursor),true);
 for(const change of [{number:0},{number:1.5},{number:2},{count:4},{startMs:fromMs+1},{endMs:cursor.endMs-1}]){
  assert.equal(currentPart(parent,{...cursor,...change}),false);
 }
 assert.equal(currentPart({...parent,toMs:parent.toMs+1000},cursor),false);
});
test("thirty hours costs at most twenty metadata reads per click and at most four in flight",async()=>{
 const longest={...parent,toMs:fromMs+30*3600000};
 let calls=0,active=0,peak=0;
 const store={async read(){calls++;peak=Math.max(++active,peak);await new Promise(r=>setImmediate(r));active--;return null;}};
 for(const bad of [-1,0,.5,24,NaN,Infinity]){
  assert.equal(await readPartIndex(longest,bad,scope,spki,store,signal,yes),null);
 }
 assert.equal(calls,0);
 const first=await readPartIndex(longest,1,scope,spki,store,signal,yes);
 assert.equal(first?.pages,23);assert.equal(calls,20);assert.equal(peak,4);
 const last=await readPartIndex(longest,23,scope,spki,store,signal,yes);
 assert.equal(calls,30);assert.equal(last?.rows[0].number,441);
 assert.equal(last?.rows.at(-1)?.endMs,longest.toMs);
});
test("SSR starts collapsed and does not query. Part links preserve day, filter, page and local midnight",()=>{
 const href=periodHref(periodSelection("2026-12-31",{hour:"23",page:"4"}),parent.id);
 let reads=0;
 const props={href,timezone:"America/Sao_Paulo"};
 const closed=renderToStaticMarkup(createElement(PeriodParts,{...props,sessionId:parent.id,cursor,
  loadIndexAction:async()=>{reads++;return null;}}));
 assert.equal(reads,0);assert.match(closed,/Consultar trechos por horário/);
 const opened=renderToStaticMarkup(createElement(PartLinks,{...props,current:1,index:{page:1,pages:1,rows:[
  {...cursor,state:"registered"},{number:2,startMs:part(1).fromMs,endMs:part(1).toMs,state:"missing"},
  {number:3,startMs:part(2).fromMs,endMs:part(2).toMs,state:"unknown"}
 ]}}));
 assert.match(opened,/31\/12.*23:58:40.*01\/01.*00:01:40/);
 assert.match(opened,/day=2026-12-31.*hour=23.*page=4.*parte=3#videos/);
 assert.match(opened,/aria-current="page"/);
 assert.match(opened,/Par registrado.*Sem par registrado.*Consulta indisponível/);
 assert.doesNotMatch(opened,/api\/pdv|<video|<img|reproduzido|fonte perdida/i);
});
