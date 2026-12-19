"use strict";
// Node 22, no extra packages. No signed URL, receipt or credentials in stdout.
const {createHash,createPrivateKey,sign,randomUUID}=require("node:crypto");
const {readFileSync,statSync}=require("node:fs");
const {join}=require("node:path");
const {homedir}=require("node:os");
const {setTimeout:sleep}=require("node:timers/promises");
const PATH="/api/internal/phase2d-s3-synthetic",ORIGIN="https://monitoria.cam";
const HOST="https://xwejfayeackbrilipgrj.storage.supabase.co";
const ROOT="/storage/v1/s3/audit-synthetic/phase2d-s3-homologacao-3c783c56-66c5-4114-a51b-9c7296031e7e/";
const SHA="5dca8a1780ed1ccc4792b1d402d62ff10b7af8476c8619821b63cfbad085b988",SIZE=3503;
const sha=b=>createHash("sha256").update(b).digest("hex");
const fail=code=>{throw new Error(code);};
const keyFile=join(homedir(),".local/state/monitoria-2d-synthetic/key.pem");
let key;
let networkRequests=0;
async function bounded(response,max=32768){
 const reader=response.body?.getReader();if(!reader)return Buffer.alloc(0);
 let n=0,parts=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>max){await reader.cancel();fail("RESPONSE_TOO_LARGE");}parts.push(value);}return Buffer.concat(parts,n);}
 finally{reader.releaseLock();}
}
async function signed(body){
 const bytes=Buffer.from(JSON.stringify(body)),id=randomUUID(),timestamp=String(Date.now()),digest=sha(bytes);
 const message=["monitoria-2d-s3-synthetic-v1","POST",PATH,timestamp,id,digest].join("\n");
 const signature=sign(null,Buffer.from(message),key).toString("base64");
 networkRequests++;
 const response=await fetch(ORIGIN+PATH,{method:"POST",body:bytes,headers:{"content-type":"application/json","x-monitoria-2d-time":timestamp,"x-monitoria-2d-id":id,"x-monitoria-2d-body-sha256":digest,"x-monitoria-2d-signature":signature},signal:AbortSignal.timeout(15000),redirect:"error",cache:"no-store"});
 const data=JSON.parse((await bounded(response)).toString());if(!response.ok)fail("BACKEND_"+response.status+"_"+(/^[a-z_]+$/.test(data.code)?data.code:"ERROR"));
 if(data.requestId!==id)fail("RESPONSE_SCOPE");
 return data;
}
async function get(url,headers={}){
 networkRequests++;
 const res=await fetch(url,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(10000)});
 const body=await bounded(res);
 return {status:res.status,body,range:res.headers.get("content-range"),cache:res.headers.get("cf-cache-status")??res.headers.get("x-cache")??"not-reported"};
}
function refused(r){return [400,401,403].includes(r.status);}
function expired(r){return refused(r)&&/requestexpired|expiredtoken|request (?:has )?expired|signature (?:has )?expired|expired (?:signature|request|token)|expiration time|token expired/i.test(r.body.toString());}
async function main(){
 if(!process.argv.includes("--synthetic-only"))fail("SYNTHETIC_ONLY_REQUIRED");
 if((statSync(keyFile).mode&0o077)!==0)fail("KEY_PERMISSIONS");
 key=createPrivateKey(readFileSync(keyFile));
 if(key.asymmetricKeyType!=="ed25519")fail("KEY_TYPE");
 let cleanup,results={};let failure=null;
 try{
  const p=await signed({action:"prepare"});
  if(p.code!=="SYNTHETIC_S3_READY"||p.byteSize!==SIZE||p.sha256!==SHA||p.expiresIn!==60)fail("FIXTURE_CONTRACT");
  const c=p.cleanup;
  if(c?.action!=="cleanup"||!new RegExp("^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}-[0-9]{13}$").test(c.run)||!Number.isSafeInteger(c.notBefore)||!(/^[a-f0-9]{64}$/.test(c.receipt)))fail("CLEANUP_CONTRACT");
  cleanup=c;
  const u=new URL(p.url);
  if(u.origin!==HOST||u.pathname!==ROOT+c.run+"/fixture.mp4"||u.username||u.password||u.hash||u.searchParams.get("X-Amz-Expires")!=="60"||u.searchParams.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||u.searchParams.has("X-Amz-Security-Token"))fail("SIGNED_PATH");
  const date=u.searchParams.get("X-Amz-Date")??"";
  if(!/^\d{8}T\d{6}Z$/.test(date))fail("SIGNED_DATE");
  const issued=Date.parse(date.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,"$1-$2-$3T$4:$5:$6Z"));
  if(!Number.isFinite(issued)||Math.abs(Date.now()-issued)>20000||c.notBefore<issued+60000||c.notBefore>Date.now()+125000)fail("CLOCK_WINDOW");
  const noSign=await get(u.origin+u.pathname);
  if(![400,401,403,404].includes(noSign.status))fail("UNSIGNED_ACCESS");
  const tampered=new URL(u),sig=tampered.searchParams.get("X-Amz-Signature")??"";
  if(!/^[a-f0-9]{64}$/.test(sig))fail("SIG_SHAPE");
  tampered.searchParams.set("X-Amz-Signature",(sig[0]==="0"?"1":"0")+sig.slice(1));
  const bad=await get(tampered);
  if(!refused(bad))fail("TAMPERED_SIGNATURE");
  const first=await get(u),repeat=await get(u),range=await get(u,{Range:"bytes=0-63"});
  if(first.status!==200||repeat.status!==200||sha(first.body)!==SHA||sha(repeat.body)!==SHA)fail("FULL_DOWNLOAD");
  if(range.status!==206||range.range!=="bytes 0-63/"+SIZE||range.body.length!==64||!range.body.equals(first.body.subarray(0,64)))fail("RANGE_DOWNLOAD");
  results.before={unsigned:noSign.status,tampered:bad.status,full:first.status,repeat:repeat.status,range:range.status,cache:[first.cache,repeat.cache,range.cache]};
  await sleep(Math.max(0,issued+65000-Date.now()));
  const post=[await get(u),await get(u,{Range:"bytes=0-63"}),await get(u,{"Cache-Control":"no-cache",Pragma:"no-cache"}),await get(u,{Range:"bytes=0-63","Cache-Control":"no-cache",Pragma:"no-cache"})];
  results.after=post.map(x=>({status:x.status,expiryConfirmed:expired(x),cache:x.cache}));
  if(post.some(x=>!expired(x)))fail("EXPIRY_NOT_PROVEN");
 }catch(e){failure=String(e?.message??"ERROR");if(!/^[A-Z0-9_]+(?:_[a-z_]+)?$/.test(failure))failure="REQUEST_OR_VALIDATION_FAILED";}
 finally{
  if(cleanup){
   try{
    const wait=cleanup.notBefore-Date.now()+1000;if(wait>130000)fail("CLEANUP_WINDOW");
    await sleep(Math.max(0,wait));
    const result=await signed(cleanup);if(result.code!=="SYNTHETIC_CLEANUP_OK")fail("CLEANUP_FAILED");
    results.cleanup="OK";
   }catch{results.cleanup="MANUAL_REQUIRED";results.syntheticRun=cleanup.run;failure=failure??"CLEANUP_FAILED";}
  }
 }
 console.log(JSON.stringify({status:failure?"SYNTHETIC_S3_FAILED":"SYNTHETIC_S3_PASSED",failure,networkRequests,customerWrites:0,customerReads:0,...results}));
 if(failure)process.exitCode=1;
}
main().catch(()=>{console.log(JSON.stringify({status:"SYNTHETIC_S3_FAILED",failure:"LOCAL_PREREQUISITE"}));process.exitCode=1;});
