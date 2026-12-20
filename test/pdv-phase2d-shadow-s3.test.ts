import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {signPhase2dShadowGet} from "../src/pdv-legal/phase2d-shadow-s3";
test("2D shadow S3 candidate: offline SDK signing binds the If-Match header and exact GET key",async()=>{
 const credentials={accessKeyId:"synthetic-access",secretAccessKey:"synthetic-secret"},key=[randomUUID(),randomUUID(),randomUUID()].join("/")+".mp4",at=new Date("2026-12-20T17:00:00Z");
 const sign=(etag:string)=>signPhase2dShadowGet(credentials,key,at,45,etag);
 const a=new URL(await sign('"'+ "a".repeat(32)+'"')),b=new URL(await sign('"'+ "b".repeat(32)+'"'));
 assert.equal(a.origin,"https://xwejfayeackbrilipgrj.storage.supabase.co");
 assert.equal(a.pathname,"/storage/v1/s3/pdv-sale-clips/"+key);
 assert.equal(a.searchParams.get("X-Amz-SignedHeaders"),"host;if-match");
 assert.equal(a.searchParams.get("X-Amz-Expires"),"45");
 assert.notEqual(a.searchParams.get("X-Amz-Signature"),b.searchParams.get("X-Amz-Signature"));
 await assert.rejects(sign('*'));
 await assert.rejects(signPhase2dShadowGet(credentials,"../bad.mp4",at,45,'"'+ "a".repeat(32)+'"'));
 await assert.rejects(signPhase2dShadowGet(credentials,key,at,61,'"'+ "a".repeat(32)+'"'));
});
