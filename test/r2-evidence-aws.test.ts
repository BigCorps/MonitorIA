import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {EVIDENCE_BUCKET} from "../src/storage/r2-evidence";

// Synthetic, process-local environment. No inherited cloud credentials. Real
// SigV4 signer, fake S3 command sink. No HTTP request or secret in test output.
function trial(enabled: string, bucket: string) {
  const child = spawnSync(process.execPath, ["--import","tsx","-e",String.raw`
    const assert = require("node:assert/strict");
    const {Readable} = require("node:stream");
    const {createHash} = require("node:crypto");
    const sdk = require("@aws-sdk/client-s3");
    const {openEvidenceR2} = require("./src/storage/r2-evidence-aws.ts");
    const id = n => "20000000-0000-4000-8000-" + String(n).padStart(12,"0");
    const scope = {organizationId:id(1),siteId:id(2),cameraId:id(3)};
    const bytes = Buffer.from("synthetic binary");
    const asset = {...scope, assetId:id(4), generationId:id(5),kind:"sale-preview",
      byteSize:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),
      expiresAtMs:Date.now()+100000};
    const ETag = '"sample"';
    let writes=0, reads=0;
    sdk.S3Client.prototype.send = async function(command, options) {
      const input = command.input;
      assert.equal(input.Bucket,"monitoria-evidencias-privadas");
      assert.match(input.Key,/^evidencias\/v1\/[0-9a-f]{64}\.jpg$/);
      assert.equal(options.abortSignal.aborted,false);
      if(command instanceof sdk.PutObjectCommand){
        writes++;
        assert.equal(input.IfNoneMatch,"*");
        assert.equal(input.ContentLength,bytes.length);
        assert.equal(input.ContentType,"image/jpeg");
        assert.deepEqual(input.Body,bytes);
        return {ETag,$metadata:{httpStatusCode:200}};
      }
      reads++;
      assert.ok(command instanceof sdk.GetObjectCommand);
      assert.equal(input.IfMatch,ETag);
      return {ETag,$metadata:{httpStatusCode:200},Body:Readable.from([bytes]),
              ContentType:"image/jpeg",ContentLength:bytes.length};
    };
    (async()=>{
      const unit = openEvidenceR2(scope, new AbortController().signal);
      if (!unit) return process.stdout.write("off");
      const {store}=unit;
      try {
        const upload=await store.upload(asset);
        const receipt=await store.put(asset,bytes);
        const read=await store.read(asset,receipt);
        assert.equal(writes,1);
        assert.equal(reads,1);
        for(const [grant,headers] of [[upload,"content-length;content-type;host;if-none-match"],[read,"host;if-match"]]){
          const query=new URL(grant.url).searchParams;
          assert.equal(query.get("X-Amz-SignedHeaders"),headers);
          assert.equal(query.get("X-Amz-Algorithm"),"AWS4-HMAC-SHA256");
          assert.ok(grant.expiresAtMs<=asset.expiresAtMs);
        }
      } finally {unit.close();}
      await assert.rejects(store.upload(asset));
      process.stdout.write("verified");
    })().catch(()=>{process.exitCode=1;});
  `], {
    timeout:20_000,encoding:"utf8",
    env:{NODE_ENV:"test", MONITORIA_EVIDENCE_R2_ENABLED:enabled, MONITORIA_EVIDENCE_R2_BUCKET:bucket,
      MONITORIA_EVIDENCE_R2_ACCOUNT_ID:"a".repeat(32),
      MONITORIA_EVIDENCE_R2_ACCESS_KEY_ID:"OFFLINE".repeat(3),
      MONITORIA_EVIDENCE_R2_SECRET_ACCESS_KEY:"OFFLINE".repeat(6)},
  });
  assert.equal(child.status,0,"offline SDK fixture failed");
  return child.stdout;
}
test("requires explicit enablement",()=>assert.equal(trial("",EVIDENCE_BUCKET),"off"));
test("rejects the separate Rubi bucket",()=>assert.equal(trial("true","monitoria-rubi-producao"),"off"));
test("real SigV4 PUT and GET, raw conditional SDK upload and streamed verification",()=>{
  assert.equal(trial("true",EVIDENCE_BUCKET),"verified");
});
