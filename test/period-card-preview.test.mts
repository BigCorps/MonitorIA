import test from "node:test";
import assert from "node:assert/strict";
import {firstPreviewFragment,validPreviewRange,PERIOD_PREVIEW_BYTES} from "../src/pdv-legal/period-card-preview.ts";
function box(type:string,bytes=1){const b=Buffer.alloc(8+bytes);b.writeUInt32BE(b.length);b.write(type,4);return b;}
test("a preview includes only the first complete fragmented MP4 segment",()=>{
 const prefix=Buffer.concat([box("ftyp"),box("moov"),box("moof"),box("mdat",100)]);
 const input=Buffer.concat([prefix,box("moof"),box("mdat",80).subarray(0,20)]);
 assert.deepEqual(Buffer.from(firstPreviewFragment(input)!),prefix);
 assert.equal(firstPreviewFragment(prefix.subarray(0,prefix.length-1)),null);
 assert.equal(firstPreviewFragment(Buffer.concat([box("ftyp"),box("moov"),box("mdat")])),null);
 assert.equal(firstPreviewFragment(Buffer.alloc(PERIOD_PREVIEW_BYTES+1)),null);
});
test("only the capped, initial byte interval of an authorized MP4 response is accepted",()=>{
 assert.equal(validPreviewRange(206,"video/mp4","bytes 0-999/100000","1000"),1000);
 assert.equal(validPreviewRange(200,"video/mp4",null,"1000"),null);
 assert.equal(validPreviewRange(206,"video/mp4","bytes 10-999/100000","990"),null);
 assert.equal(validPreviewRange(206,"video/mp4","bytes 0-524288/900000","524289"),null);
 assert.equal(validPreviewRange(206,"video/mp4","bytes 0-999/100000","999"),null);
 assert.equal(validPreviewRange(206,"text/html","bytes 0-999/100000","1000"),null);
});
