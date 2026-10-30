import test from "node:test";
import assert from "node:assert/strict";
import {createVisualJobSpec,visualJobSpecDigest,hydrateVisualJobSpec} from "../src/pdv-legal/visual-job-spec";
const id="00000000-0000-4000-8000-000000000001";
const clip={assetId:id,filePath:"/private/a.mp4",sha256:"a".repeat(64),clipStartedAt:"2026-10-27T12:00:00Z"};
const manifest={version:1,organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",authorizationReference:"ref",startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z",deadline:"2099-10-27T12:00:00Z",clockOffsetSeconds:0,clockUncertaintyMs:0,unitsComparable:false,sessionWindowComplete:false,sessions:[{id,startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z"}],zone:[{x:0,y:0},{x:1,y:0},{x:1,y:1}],direction:"left-to-right",clips:[clip],sales:[]};
const verified=[{assetId:id,sha256:clip.sha256,clipStartedAt:clip.clipStartedAt}];
test("spec digest ignores local paths and volatile execution deadline",()=>{
 const a=createVisualJobSpec(manifest,verified),b=createVisualJobSpec({...manifest,deadline:"2099-11-27T12:00:00Z",clips:[{...clip,filePath:"/another/a.mp4"}]},verified);
 assert.equal(visualJobSpecDigest(a),visualJobSpecDigest(b));
 assert.doesNotMatch(JSON.stringify(a),/filePath|deadline|private/);
 assert.ok(Object.isFrozen(a)&&Object.isFrozen(a.clips)&&Object.isFrozen(a.clips[0]));
 const hydrated=hydrateVisualJobSpec(a,[{assetId:id,sha256:clip.sha256,filePath:"/download/a.mp4"}],manifest.deadline);
 assert.equal(hydrated.clips[0]?.filePath,"/download/a.mp4");
 assert.equal(visualJobSpecDigest(createVisualJobSpec(hydrated,verified)),visualJobSpecDigest(a));
});
test("unverified timing, altered evidence or extra secret fields are refused",()=>{
 assert.throws(()=>createVisualJobSpec(manifest,[]));
 assert.throws(()=>createVisualJobSpec(manifest,[{...verified[0]!,sha256:"b".repeat(64)}]));
 assert.throws(()=>createVisualJobSpec({...manifest,password:"secret"},verified));
 const spec=createVisualJobSpec(manifest,verified);
 assert.throws(()=>visualJobSpecDigest({...spec,apiToken:"secret"}));
 assert.throws(()=>hydrateVisualJobSpec(spec,[{assetId:id,sha256:"b".repeat(64),filePath:"/x"}],manifest.deadline));
 assert.throws(()=>visualJobSpecDigest({...spec,clips:[{...spec.clips[0],timingVerified:false}]}));
 assert.notEqual(visualJobSpecDigest(spec),visualJobSpecDigest({...spec,clips:[{...spec.clips[0],sha256:"b".repeat(64)}]}));
});
