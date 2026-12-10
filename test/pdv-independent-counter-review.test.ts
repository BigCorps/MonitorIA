import test from "node:test";
import assert from "node:assert/strict";
import {selectCounterReviewIndices,selectContinuousCounterReviewIndices,corroborateCounterReview} from "../src/pdv-legal/counter-review-selection";
const frames=Array.from({length:64},(_,i)=>({evidenceId:"f"+i,offsetMs:i*1900,sha256:"h"+i,score:i>=25&&i<=32?100:0}));
test("sample selects peak inventory window and bounded temporal anchors",()=>{
 const selected=selectCounterReviewIndices(frames);
 assert.equal(selected.length,12);assert.equal(selected[0],0);assert.equal(selected.at(-1),63);assert.ok(selected.filter(i=>i>=25&&i<=32).length>=2);
});
const s=(frameNumber:number,visibleItems:number,confidence=.92)=>({frameNumber,visibleItems,confidence,groups:[{kind:"bottle_or_can",count:visibleItems}]});
test("11 distinct visible cans corroborated: no grouping or adding frames",()=>{
 const r=corroborateCounterReview([s(1,8),s(2,11),s(3,11),s(4,7)],frames.slice(0,4));assert.equal(r.count,11);
});
test("single frame, repeated citation, identical source, bad totals, and low confidence fail closed",()=>{
 const subset=frames.slice(0,4);
 assert.equal(corroborateCounterReview([s(1,11)],subset).count,null);
 assert.equal(corroborateCounterReview([s(1,11),s(1,11)],subset).count,null);
 assert.equal(corroborateCounterReview([s(1,11),s(2,11)],[subset[0]!,{...subset[1]!,sha256:subset[0]!.sha256}]).count,null);
 assert.equal(corroborateCounterReview([s(1,11,.7),s(2,11)],subset).count,null);
 assert.equal(corroborateCounterReview([{...s(1,11),groups:[{kind:"bottle_or_can",count:10}]},s(2,11)],subset).count,null);
});


test("continuous profile expands adaptive selection to 32 without weakening corroboration",()=>{
 const selected=selectCounterReviewIndices(frames,32);
 assert.equal(selected.length,32);assert.equal(selected[0],0);assert.equal(selected.at(-1),63);
 assert.equal(new Set(selected).size,32);assert.ok(selected.every((n,i)=>i===0||n>selected[i-1]!));
 const samples=selected.map(i=>frames[i]!);
 assert.equal(corroborateCounterReview([s(31,4),s(32,4)],samples).count,4);
 assert.equal(corroborateCounterReview([s(31,4)],samples).count,null);
 assert.throws(()=>selectCounterReviewIndices(frames,33),/frame_limit/);
});

test("attended selection reserves real nearby distinct pairs and the same frame ceiling",()=>{
 const short=Array.from({length:64},(_,i)=>({evidenceId:"p"+i,offsetMs:i*500,sha256:"hash"+i,score:i>=19&&i<=22?100:0}));
 const selected=selectContinuousCounterReviewIndices(short,32);
 assert.equal(selected.length,32);assert.equal(selected[0],0);assert.equal(selected.at(-1),63);
 assert.ok(selected.some(i=>i>=19&&i<=22&&selected.some(j=>j>i&&j<=22&&short[j]!.offsetMs-short[i]!.offsetMs>=500)));
 assert.deepEqual(selectContinuousCounterReviewIndices(short,32),selected);
 const cups={frameNumber:1,visibleItems:1,confidence:.92,groups:[{kind:"other_merchandise",count:1}]};
 assert.equal(corroborateCounterReview([cups,{...cups,frameNumber:2}],short,true).count,1);
 assert.equal(corroborateCounterReview([cups,{...cups,frameNumber:2}],short).count,null);
});
test("two different hashes must belong to the same sufficiently separated corroborating pair",()=>{
 const cluster=[
  {evidenceId:"a",offsetMs:0,sha256:"same",score:1},
  {evidenceId:"b",offsetMs:200,sha256:"different",score:1},
  {evidenceId:"c",offsetMs:500,sha256:"same",score:1},
 ];
 assert.equal(corroborateCounterReview([s(1,2),s(2,2),s(3,2)],cluster).count,null);
 assert.equal(corroborateCounterReview([s(1,2),s(2,2),s(3,2)],[...cluster.slice(0,2),{...cluster[2]!,offsetMs:700}]).count,2);
});
