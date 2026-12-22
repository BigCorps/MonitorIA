import test from "node:test";
import assert from "node:assert/strict";
import {describeUncorroborated,counterFailureReason} from "../../src/pdv-legal/counter-review-selection";

test("diagnostics retain overlapping rejection counts without evidence",()=>{
 const sample={frameNumber:1,visibleItems:2,confidence:0.79,groups:[{kind:"packaged_item",count:1}]};
 assert.deepEqual(describeUncorroborated([sample,{...sample,confidence:0.8,visibleItems:1}],0),
 {returned:2,accepted:0,duplicateFrame:true,lowConfidence:1,inconsistentSum:1});
 assert.deepEqual(describeUncorroborated([],0),{returned:0,accepted:0,duplicateFrame:false,lowConfidence:0,inconsistentSum:0});
});
test("counter failure tags never include upstream text or arbitrary stages",()=>{
 assert.equal(counterFailureReason(new Error("counter_crop_size"),"frames"),"counter_crop_size");
 assert.equal(counterFailureReason(new Error("counter_crop_size?secret"),"frames"),"counter_review_failed_frames");
 assert.equal(counterFailureReason(Object.assign(new Error("private"),{name:"TimeoutError"}),"provider"),"counter_review_failed_provider_aborted");
 assert.equal(counterFailureReason("private","private"),"counter_review_failed_unknown");
});
