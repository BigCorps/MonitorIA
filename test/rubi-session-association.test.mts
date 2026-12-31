import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {rubiSessionAnchor,rubiSessionAssociationKey,readRubiSessionAssociation,commitRubiSessionAssociation} from "../src/pdv-legal/rubi-session-association.ts";
import type {RubiBindings} from "../src/pdv-legal/rubi-visit-authority";
import type {CatalogStore,PublishAuthority} from "../src/pdv-legal/rubi-visit-catalog";
const h=(s:string)=>createHash("sha256").update(s).digest("hex");
const uuid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const now=Date.now(),from=now-400000,to=now-200000;
const org=uuid(1),site=uuid(2),camera=uuid(3),profile=uuid(4);
const b={organizationId:org,siteId:site,cameras:[{profileId:profile}]} as unknown as RubiBindings;
const snap={id:uuid(5),organizationId:org,siteId:site,cameraId:camera,sessionType:"visitor_stay",status:"completed",
 startedAt:new Date(from).toISOString(),endedAt:new Date(to).toISOString(),chapterCount:2,probablePeopleCount:1,
 chapters:[0,1].map(i=>({chapterId:uuid(6+i),eventId:uuid(8+i),order:i+1,chapterType:i?"departure":"arrival",
 profileId:profile,profileVersion:1,startedAt:new Date(from+i*100000).toISOString(),endedAt:new Date(from+(i+1)*100000).toISOString(),
 eventType:"scene_change",humanVerdict:null as string|null}))};
const anchor=rubiSessionAnchor(snap,b,camera)!;
const keys=generateKeyPairSync("ed25519"),pub=keys.publicKey.export({format:"der",type:"spki"}),sd=h("scope");
const a={scopeDigest:sd,lookup:anchor.lookup,sessionRevision:anchor.revision,fromMs:from,toMs:to,
 slot:{visitRef:h("visit"),viewVersion:h("view")},authorityRevision:h("authority"),issuedAtMs:now-100,
 untilMs:now+10000,subject:"operational_session"};
function wire(v:unknown,domain="rubi-operational-session-association-v1\0"){
 const body=JSON.stringify(v);
 return JSON.stringify({body,signature:sign(null,Buffer.from(domain+sd+"\0"+body),keys.privateKey).toString("hex")});
}
const signal=new AbortController().signal;
test("exact existing session anchor, no fiscal identity, rejects partial, foreign and changed profile",()=>{
 assert.ok(anchor);assert.deepEqual(rubiSessionAnchor({...snap,chapters:[...snap.chapters].reverse()},b,camera),anchor);
 for(const s of [{...snap,organizationId:uuid(99)},{...snap,status:"closed_by_inactivity"},{...snap,chapterCount:3},
  {...snap,probablePeopleCount:2},{...snap,chapters:[snap.chapters[0]!,snap.chapters[0]!]},
  {...snap,chapters:[snap.chapters[0]!,{...snap.chapters[1]!,order:4}]},
  {...snap,chapters:[snap.chapters[0]!,{...snap.chapters[1]!,profileVersion:2}]},
  {...snap,chapters:[snap.chapters[0]!,{...snap.chapters[1]!,humanVerdict:"irrelevant"}]}])assert.equal(rubiSessionAnchor(s,b,camera),null);
 const changed=rubiSessionAnchor({...snap,chapters:[snap.chapters[0]!,{...snap.chapters[1]!,eventType:"movement"}]},b,camera)!;
 assert.equal(changed.lookup,anchor.lookup);assert.notEqual(changed.revision,anchor.revision);
});
test("signature domains, revision, scope, lifetime and no implicit fiscal claim",()=>{
 assert.ok(readRubiSessionAssociation(wire(a),sd,anchor,pub,now));
 for(const bad of [wire({...a,scopeDigest:h("other")}),wire({...a,sessionRevision:h("wrong")}),
   wire({...a,untilMs:now}),wire({...a,subject:"fiscal_sale"}),wire({...a,hasPayment:false}),
   wire(a,"rubi-panel-association-v1\0")])assert.equal(readRubiSessionAssociation(bad,sd,anchor,pub,now),null);
 assert.equal(readRubiSessionAssociation(wire(a),sd,{...anchor,revision:h("new")},pub,now),null);
 assert.equal(readRubiSessionAssociation(wire(a),sd,anchor,pub,now+20000),null);
 assert.match(rubiSessionAssociationKey(sd,anchor.lookup),/^visitas\/associacoes\/v1\/[a-f0-9]{64}\.json$/);
});
function context(){
 let value:{etag:string;body:string}|null=null,writes=0;let race=false,live=true,publications=0;
 const store:CatalogStore={read:async()=>value,cas:async(_k,prev,body)=>{
  writes++;if(race||(value?.etag??null)!==prev)return false;
  value={etag:'"'+writes+'"',body};return true;}};
 const authority={kind:"verified_visit",revision:a.authorityRevision,slot:a.slot,proofRef:h("proof"),validUntilMs:a.untilMs,
  expected:[0,1].map(()=>({object:{visit:a.slot.visitRef},captureStartMs:from,captureEndMs:to,expiresMs:a.untilMs}))} as unknown as PublishAuthority;
 const commit=(w=wire(a),previous:null|string=null,auth=authority,changed=anchor)=>commitRubiSessionAssociation(
   {scopeDigest:sd,anchor:changed,wire:w,publicKeySpki:pub,previousAssociationRevision:previous},store,async()=>auth,
   async(slot,resolve,s)=>{publications++;return await resolve(slot,s)?{state:"published",receipt:h("receipt"),sourceRelease:false}:null;},
   async()=>live,signal,()=>now);
 return {commit,authority,get writes(){return writes},get publications(){return publications},get value(){return value},
  race:()=>race=true,revoke:()=>live=false};
}
test("conditional creation and exact idempotent retry; no source release",async()=>{
 const c=context();const first=await c.commit();assert.ok(first);assert.equal(first.sourceRelease,false);assert.equal(c.writes,1);
 assert.deepEqual(await c.commit(),first);assert.equal(c.writes,1);
 c.revoke();assert.equal(await c.commit(),null);
});
test("approximate authority, wrong exact interval or CAS race cannot attach a visit",async()=>{
 const c=context();assert.equal(await c.commit(wire(a),null,{...c.authority,kind:"approximate_window",proofRef:null}),null);
 const wrong={...c.authority,expected:c.authority.expected.map(e=>({...e,captureStartMs:from-1}))} as unknown as PublishAuthority;
 assert.equal(await c.commit(wire(a),null,wrong),null);assert.equal(c.writes,0);assert.equal(c.publications,0);
 c.race();assert.equal(await c.commit(),null);assert.equal(c.value,null);
});
test("new signed session revision updates same key with exact prior CAS, old URL fails",async()=>{
 const c=context(),first=await c.commit();assert.ok(first);
 const changed=rubiSessionAnchor({...snap,chapters:[snap.chapters[0]!,{...snap.chapters[1]!,eventType:"movement"}]},b,camera)!;
 const updated={...a,sessionRevision:changed.revision,issuedAtMs:now-10};
 assert.equal(await c.commit(wire(updated),h("wrong"),c.authority,changed),null);
 const second=await c.commit(wire(updated),first.associationRevision,c.authority,changed);assert.ok(second);
 assert.notEqual(second.associationRevision,first.associationRevision);assert.equal(c.writes,2);
 assert.equal(readRubiSessionAssociation(c.value!.body,sd,anchor,pub,now),null);
 assert.equal(await c.commit(wire(a),second.associationRevision),null);
});
