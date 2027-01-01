import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {matchRescues,rescueDay,rescueEnd,rescueTTL} from "../src/pdv-legal/rubi-rescue";
import {approvedRescue} from "../src/pdv-legal/rubi-rescue-proof";
const scope="1".repeat(64),eventId="00000000-0000-4000-8000-000000000001";
const w={eventId,fromMs:rescueDay+2301,toMs:rescueDay+50100,expires:rescueDay+8*86400000};
const stem="CAIXA-000002-000050-001-",size=1500;
const obj=(prefix="")=>({name:prefix+stem+"a".repeat(64)+".mp4",size,etag:'"test"'});
const proof=(pre="")=>createHash("sha256").update(JSON.stringify([scope,eventId,w.fromMs,w.toMs,pre+stem,size])).digest("hex");
const known=(s:string)=>proof()===s;
test("ties each request to the exact scope, event, time in milliseconds, ordinal and bytes",()=>{
 const [r]=matchRescues(scope,[w],[obj()],known,rescueEnd);
 assert.deepEqual(r.info,{eventId,fromMs:w.fromMs,toMs:w.toMs,index:1,partial:false,total:1});
 assert.equal(r.until,w.fromMs+rescueTTL);
 assert.equal(approvedRescue(proof()),false);
 for(const patch of [{eventId:eventId.replace(/1$/,"2")},{fromMs:w.fromMs+1},{toMs:w.toMs+1},{expires:rescueEnd}]){
  assert.deepEqual(matchRescues(scope,[{...w,...patch}],[obj()],known,rescueEnd),[]);
 }
 for(const patch of [{size:1501},{name:obj().name.replace("001-","002-")},{name:obj().name.replace("CAIXA","GERAL")}]){
  assert.deepEqual(matchRescues(scope,[w],[{...obj(),...patch}],known,rescueEnd),[]);
 }
 assert.deepEqual(matchRescues("b".repeat(64),[w],[obj()],known,rescueEnd),[]);
});
test("separate fragments stay ordered, partial, and cannot be substituted or counted as two events",()=>{
 const one=obj("PARCIAL-1-"),two=obj("PARCIAL-2-");
 const yes=(s:string)=>[proof("PARCIAL-1-"),proof("PARCIAL-2-")].includes(s);
 const out=matchRescues(scope,[w],[two,one],yes,rescueEnd);
 assert.deepEqual(out.map(x=>[x.info.index,x.info.total,x.info.partial]),[[1,2,true],[2,2,true]]);
 assert.equal(new Set(out.map(x=>x.info.eventId)).size,1);
 assert.equal(matchRescues(scope,[w],[one],yes,rescueEnd)[0].info.partial,true);
 for(const input of [[two],[one,one],[obj(),one],[obj(),obj()]]){
  assert.deepEqual(matchRescues(scope,[w],input,()=>true,rescueEnd),[]);
 }
});
test("deny missing, expired, repeated and out-of-day requests",()=>{
 assert.deepEqual(matchRescues(scope,[],[obj()],known,rescueEnd),[]);
 assert.deepEqual(matchRescues(scope,[w,w],[obj()],known,rescueEnd),[]);
 for(const at of [rescueEnd-1,w.fromMs+rescueTTL,rescueEnd+rescueTTL,NaN])
  assert.deepEqual(matchRescues(scope,[w],[obj()],known,at),[]);
 for(const fromMs of [w.toMs,rescueDay-1,rescueEnd,NaN])
  assert.deepEqual(matchRescues(scope,[{...w,fromMs}],[obj()],()=>true,rescueEnd),[]);
});
