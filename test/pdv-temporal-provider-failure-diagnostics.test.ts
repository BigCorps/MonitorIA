import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {classifyPdvProviderFailure} from "../src/vision/pdv-temporal-provider";

test("provider error diagnostics classify only safe metadata",()=>{
 assert.deepEqual(classifyPdvProviderFailure({status:400,code:"invalid_json_schema",message:"SENSITIVE_PRIVATE_IMAGE"},false),{
  category:"request_rejected",httpStatus:400,code:"invalid_json_schema",
 });
 assert.deepEqual(classifyPdvProviderFailure({status:413,code:"secret_token",message:"secret"},false),{
  category:"payload_too_large",httpStatus:413,code:null,
 });
 assert.equal(classifyPdvProviderFailure({status:401},false).category,"authentication_failed");
 assert.equal(classifyPdvProviderFailure({status:403},false).category,"authentication_failed");
 assert.equal(classifyPdvProviderFailure({status:404},false).category,"model_unavailable");
 assert.equal(classifyPdvProviderFailure({status:429,code:"rate_limit_exceeded"},false).category,"rate_limited");
 assert.equal(classifyPdvProviderFailure({status:502},false).category,"provider_unavailable");
 assert.equal(classifyPdvProviderFailure({status:422},false).category,"request_rejected");
 assert.deepEqual(classifyPdvProviderFailure(new Error("SIGNED_URL_AND_KEY"),false),{
  category:"transport_or_sdk_error",httpStatus:null,code:null,
 });
 assert.deepEqual(classifyPdvProviderFailure({status:500,secret:"DO_NOT_LOG"},true),{
  category:"timeout",httpStatus:500,code:null,
 });
});
test("provider logs never include raw errors, secrets or image payloads",async()=>{
 const source=await readFile(new URL("../src/vision/pdv-temporal-provider.ts",import.meta.url),"utf8");
 assert.match(source,/console\.warn\("pdv_temporal_provider_rejected",\{/);
 assert.match(source,/classifyPdvProviderFailure\(error,controller\.signal\.aborted\)/);
 assert.doesNotMatch(source,/console\.warn\([^\n]*(?:error\.message|error\.response|apiKey|dataUrl|signedUrl|images|sequence)/);
 const safe=classifyPdvProviderFailure({status:400,message:"secret",code:"raw_secret"},false);
 const serialized=JSON.stringify(safe);
 assert.ok(!serialized.includes("secret"));
 assert.deepEqual(Object.keys(safe).sort(),["category","code","httpStatus"]);
});
