"use strict";
// Node 22; read existing synthetic-only private key. One explicit proof,
// no service install, no cron, no camera access, no URL or secret in output.
const {createHash,createPrivateKey,randomUUID,sign}=require("node:crypto");
const {readFileSync,statSync}=require("node:fs");
const {join}=require("node:path");
const {homedir}=require("node:os");
const origin="https://monitoria.cam",path="/api/internal/phase2d-s3-conditional";
async function main(){
 if(!process.argv.includes("--synthetic-only"))throw Error("SYNTHETIC_ONLY_REQUIRED");
 const file=join(homedir(),".local/state/monitoria-2d-synthetic/key.pem");
 if(statSync(file).mode&0o077)throw Error("KEY_PERMISSIONS");
 const key=createPrivateKey(readFileSync(file));
 if(key.asymmetricKeyType!=="ed25519")throw Error("KEY_TYPE");
 async function post(body){
  const raw=Buffer.from(JSON.stringify(body)),time=String(Date.now()),nonce=randomUUID(),digest=createHash("sha256").update(raw).digest("hex");
  const proof=sign(null,Buffer.from(["monitoria-2d-s3-conditional-v1","POST",path,time,nonce,digest].join("\n")),key).toString("base64");
  const r=await fetch(origin+path,{method:"POST",body:raw,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(50000),headers:{"content-type":"application/json","x-monitoria-2d-time":time,"x-monitoria-2d-id":nonce,"x-monitoria-2d-body-sha256":digest,"x-monitoria-2d-signature":proof}});
  const declared=Number(r.headers.get("content-length")??0);if(declared>8192)throw Error("RESPONSE_LIMIT");
  const reader=r.body?.getReader();if(!reader)throw Error("RESPONSE_MISSING");
  let size=0;const parts=[];
  try{for(;;){const c=await reader.read();if(c.done)break;size+=c.value.length;if(size>8192)throw Error("RESPONSE_LIMIT");parts.push(c.value);}}
  finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
  const data=JSON.parse(Buffer.concat(parts,size).toString());
  if(data.requestId!==undefined&&data.requestId!==nonce)throw Error("RESPONSE_SCOPE");
  return {http:r.status,data};
 }
 const {http,data}=await post({action:"prove"});
 let cleanup=data.cleanup;
 if(cleanup==="RETRY_REQUIRED"&&data.cleanupRequest){
  try{const wait=data.cleanupRequest.notBefore-Date.now()+1000;if(!Number.isSafeInteger(wait)||wait>130000)throw Error("CLEANUP_WINDOW");if(wait>0)await new Promise(r=>setTimeout(r,wait));const r=await post(data.cleanupRequest);if(r.http===200&&r.data.code==="SYNTHETIC_CONDITIONAL_CLEANUP_OK")cleanup="OK_AFTER_RETRY";}catch{}
 }
 const allowed=["initial","matching","missing","tampered","stale","new_object","new_matching"];
 const statuses=Object.fromEntries(allowed.filter(k=>Number.isInteger(data.statuses?.[k])).map(k=>[k,data.statuses[k]]));
 const passed=http===200&&data.code==="SYNTHETIC_CONDITIONAL_PASSED"&&cleanup==="OK"&&data.customerReads===0&&data.customerWrites===0&&statuses.stale===412&&statuses.matching===200&&statuses.new_matching===200;
 console.log(JSON.stringify({status:passed?"SYNTHETIC_CONDITIONAL_PASSED":"SYNTHETIC_CONDITIONAL_FAILED",http,failure:typeof data.failure==="string"&&/^[a-z_]+$/.test(data.failure)?data.failure:null,statuses,cleanup:typeof cleanup==="string"&&/^[A-Z_]+$/.test(cleanup)?cleanup:"UNKNOWN",storageGets:Number.isSafeInteger(data.storageGets)?data.storageGets:null,syntheticWrites:Number.isSafeInteger(data.syntheticWrites)?data.syntheticWrites:null,customerReads:data.customerReads===0?0:null,customerWrites:data.customerWrites===0?0:null,...(typeof data.syntheticRun==="string"&&/^[a-f0-9-]{36}-[0-9]{13}$/.test(data.syntheticRun)?{syntheticRun:data.syntheticRun}:{})}));
 if(!passed)process.exitCode=1;
}
main().catch(()=>{console.log(JSON.stringify({status:"SYNTHETIC_CONDITIONAL_FAILED",failure:"LOCAL_OR_NETWORK_PREREQUISITE"}));process.exitCode=1;});
