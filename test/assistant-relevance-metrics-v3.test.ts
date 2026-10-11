import test from "node:test";
import assert from "node:assert/strict";
import { relevanceMetrics } from "../src/assistant/relevance-metrics-v3";
test("top-k capacity is additional information, never replacement of full relevant labels",()=>{
  const expected=Array.from({length:11},(_,i)=>String(i));
  const result=relevanceMetrics([{expected,selected:expected.slice(0,5)}],5);
  assert.equal(result.goldEligible,11);assert.equal(result.recallEligible,5/11);
  assert.equal(result.attainableRecallAtK,1);assert.equal(result.unavoidableTopKMisses,6);
  assert.equal(relevanceMetrics([{expected,selected:expected}],12).recallEligible,1);
});
test("skipped positives and empty false positives remain visible without duplicate hits",()=>{
  const result=relevanceMetrics([{expected:['a'],selected:[],skipped:true},{expected:['b'],selected:['b','b']},{expected:[],selected:['x']}],5);
  assert.equal(result.goldAll,2);assert.equal(result.goldEligible,1);assert.equal(result.semanticRecallAll,.5);
  assert.equal(result.precision,.5);assert.equal(result.emptyFalsePositives,1);assert.equal(result.skipped,1);
  assert.equal(relevanceMetrics([{expected:[],selected:[]}],5).recallEligible,null);
});
