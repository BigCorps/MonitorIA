import test from "node:test";
import assert from "node:assert/strict";
import {validateTemporalUpload,type TemporalUploadScope,type ApprovedTemporalAnchor} from "../src/pdv-legal/temporal-upload";
const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002",hash="a".repeat(64);
const scope:TemporalUploadScope={organizationId:id,cameraId:id,requestId:id,assetId:id,mediaSha256:hash,runId:id,outputStartPtsMs:0,outputEndPtsMs:1000,maxUncertaintyMs:100,maxMappingGapMs:250};
const anchor={sourcePtsMs:5000,measuredUtc:"2026-10-27T12:00:00Z",measurementUncertaintyMs:20,maxDriftPpm:100,calibrationId:id,validUntilUtc:"2026-10-27T13:00:00Z",origin:"measured_calibrated_clock" as const};
const calibration:ApprovedTemporalAnchor={organizationId:id,cameraId:id,runId:id,approved:true,revoked:false,anchor};
const upload={version:1,organizationId:id,cameraId:id,requestId:id,assetId:id,provenance:{version:1,mediaSha256:hash,runId:id,anchor,mapping:[0,250,500,750,1000].map(v=>({sourcePtsMs:5000+v,outputPtsMs:v})),gaps:[],discontinuities:[]}};
test("valid proof produces deterministic unapproved timing row only",()=>{
 const row=validateTemporalUpload(upload,scope,calibration);assert.equal(row.first_frame_at,"2026-10-27T12:00:00.000Z");assert.equal(row.approved,false);assert.equal(row.approval_reference,null);assert.deepEqual(validateTemporalUpload(upload,scope,calibration),row);assert.doesNotMatch(JSON.stringify(row),/mapping|measuredUtc|runId|requestId/);
});
test("self-approved, foreign scope/hash/request and unknown fields are refused",()=>{
 for(const changed of [{...upload,organizationId:other},{...upload,cameraId:other},{...upload,requestId:other},{...upload,assetId:other},{...upload,secret:"private"},{...upload,provenance:{...upload.provenance,mediaSha256:"b".repeat(64)}},{...upload,provenance:{...upload.provenance,anchor:{...anchor,measurementUncertaintyMs:0}}}])assert.throws(()=>validateTemporalUpload(changed,scope,calibration),/^Error: pdv_temporal_upload_rejected$/);
 assert.throws(()=>validateTemporalUpload(upload,scope,{...calibration,approved:false} as unknown as ApprovedTemporalAnchor),/rejected/);
 assert.throws(()=>validateTemporalUpload(upload,scope,{...calibration,revoked:true} as unknown as ApprovedTemporalAnchor),/rejected/);
});
test("missing anchors/gaps/discontinuity and unbounded data are refused",()=>{
 for(const p of [{...upload.provenance,anchor:null},{...upload.provenance,mapping:upload.provenance.mapping.filter((_,i)=>i!==2)},{...upload.provenance,gaps:[{sourceFromMs:5200,sourceToMs:5300}]},{...upload.provenance,discontinuities:[{sourcePtsMs:5500,reason:"clock_jump"}]},{...upload.provenance,anchor:{...anchor,origin:"file_mtime"}}])assert.throws(()=>validateTemporalUpload({...upload,provenance:p},scope,calibration),/rejected/);
 assert.throws(()=>validateTemporalUpload({...upload,large:"x".repeat(300000)},scope,calibration),/rejected/);
});

test("persistence only inserts pending candidate with DO NOTHING, never changes approval",async()=>{
 const {persistPendingTemporalUpload}=await import("../src/pdv-legal/temporal-upload");
 type Client=Parameters<typeof persistPendingTemporalUpload>[0];
 let calls=0;
 const admin={from:(table:string)=>{assert.equal(table,"pdv_visual_evidence_timings");return {upsert:async(row:Record<string,unknown>,options:unknown)=>{calls++;assert.equal(row.approved,false);assert.equal(row.approval_reference,null);assert.equal("revoked_at" in row,false);assert.deepEqual(options,{onConflict:"id",ignoreDuplicates:true});return {error:null};}};}} as unknown as Client;
 const a=await persistPendingTemporalUpload(admin,upload,scope,calibration),b=await persistPendingTemporalUpload(admin,upload,scope,calibration);
 assert.equal(a.id,b.id);assert.equal(calls,2);
 const denied={from:()=>({upsert:async()=>({error:{message:"private database failure"}})})} as unknown as Client;
 await assert.rejects(()=>persistPendingTemporalUpload(denied,upload,scope,calibration),/^Error: pdv_temporal_upload_unavailable$/);
});

test("new completion never retains old temporal proof",async()=>{
 const {temporalCompletionMetadata}=await import("../src/pdv-legal/temporal-upload");
 assert.deepEqual(temporalCompletionMetadata({normal:"keep",integrationTimingStatus:"reported_unverified",integrationTimingProvenance:{secret:"old"}},undefined,null,false),{normal:"keep"});
 assert.deepEqual(temporalCompletionMetadata({normal:"keep",integrationTimingProvenance:{old:true}},null,"a".repeat(64),true),{normal:"keep"});
});
