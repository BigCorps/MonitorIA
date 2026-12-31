import test from "node:test";
import assert from "node:assert/strict";
import {compareReviewedExit} from "../src/lib/visit-measured-units";
import {linkedReviewState,parseLinkedDecision,periodMovementBalance,type ReceiptChoice} from "../src/pdv-legal/rubi-human-review";

const key="a".repeat(64),other="b".repeat(64);
const ticket:ReceiptChoice={key,at:"2026-12-30T13:10:33-03:00",channel:"tef",paidCents:"1500",
 paidQuantityMilli:"2000",claimed:false,items:[{name:"Teste",quantityMilli:"1000",occurrences:2}]};
const app:ReceiptChoice={...ticket,key:other,channel:"ecommerce"};

test("a supported exit is independent of the shelf balance and the two channels must be separately attested",()=>{
 assert.equal(periodMovementBalance({taken:3,returned:2}),1);
 assert.deepEqual(compareReviewedExit(5,[ticket,app],true),{exit:5,paid:4,difference:1});
 assert.deepEqual(compareReviewedExit(0,[ticket],true),{exit:0,paid:2,difference:-2});
 assert.equal(compareReviewedExit(null,[ticket],true),null);
 assert.equal(compareReviewedExit(2,[],true),null);
 assert.equal(compareReviewedExit(2,[ticket,ticket],true),null);
 assert.equal(compareReviewedExit(2,[ticket],false),null);
 assert.equal(compareReviewedExit(2,[{...ticket,claimed:true}],true),null);
 assert.equal(compareReviewedExit(2,[{...ticket,paidQuantityMilli:"3000"}],true),null);
 assert.equal(compareReviewedExit(2,[{...ticket,items:[{quantityMilli:"500",occurrences:4}]}],true),null);
});
test("linked form rejects missing confirmation, missing exit, duplicate, raw ID and incompatible decisions",()=>{
 const form=new FormData();
 for(const [k,v] of Object.entries({session:"10000000-0000-4000-8000-000000000001",source:other,version:"0",decision:"checked",units:"0",taken:"",returned:"",part:"1",receipt:key,confirmed:"yes",linkVersion:"yes"}))form.set(k,v);
 assert.deepEqual(parseLinkedDecision(form)?.links,[key]);
 for(const [k,v] of [["units",""],["receipt","0".repeat(24)],["decision","reopened"],["removeLinks","yes"],["confirmed","no"]]){
  const old=form.get(k);form.set(k,v);assert.equal(parseLinkedDecision(form),null);
  if(old===null)form.delete(k);else form.set(k,old);
 }
 form.append("receipt",key);assert.equal(parseLinkedDecision(form),null);
 form.set("receipt",other);form.append("receipt",key);form.set("comparable","yes");
 assert.equal(parseLinkedDecision(form)?.comparable,true);
 form.delete("confirmed");assert.equal(parseLinkedDecision(form),null);
 form.delete("comparable");form.delete("receipt");form.set("removeLinks","yes");
 assert.equal(parseLinkedDecision(form)?.removeLinks,true);
 form.delete("linkVersion");assert.equal(parseLinkedDecision(form),null);
});
test("stale or orphaned links and private fields cannot be rendered as current",()=>{
 const base={state:"ready",source:key,version:1,changed:false,decision:"recheck",units:2,taken:null,returned:null,
  recordedAt:ticket.at,links:[ticket.key],choices:[ticket,app],comparable:true};
 assert.equal(linkedReviewState.safeParse(base).success,true);
 for(const bad of [{changed:true},{choices:[app]},{choices:[{...ticket,claimed:true}]},{choices:[{...ticket,owner:key}]},
   {choices:[ticket,ticket]},{links:[]},{units:null},{decision:"reopened"}]){
  assert.equal(linkedReviewState.safeParse({...base,...bad}).success,false);
 }
});
