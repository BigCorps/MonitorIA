import assert from "node:assert/strict";
import test from "node:test";
import {classifyLead,isValidAnswers,questions} from "../src/lib/marketing-qualification.js";
const a={industry:"store",cameras:"4-9",recording:"dvr",computer:"windows",urgency:"week",goal:"checkout",decision:"me"};
test("seven qualification questions and exact allowed values",()=>{
 assert.equal(questions.length,7);
 assert.equal(new Set(questions.map(q=>q.key)).size,7);
 assert.ok(isValidAnswers(a));
 assert.equal(isValidAnswers({...a,recording:"invalid"}),false);
});
test("standard hot, warm, VIP and technical-review paths",()=>{
 assert.equal(classifyLead(a).grade,"hot");
 assert.equal(classifyLead({...a,cameras:"10-30"}).next,"vip");
 assert.equal(classifyLead({...a,industry:"security"}).grade,"vip");
 assert.equal(classifyLead({...a,cameras:"1-3"}).grade,"warm");
 for(const patch of [{recording:"cloud"},{computer:"no"},{recording:"unknown",computer:"unknown"}]){
 const result=classifyLead({...a,...patch});
 assert.equal(result.grade,"review");assert.equal(result.next,"technical");
 }
});
