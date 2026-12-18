/** Hosted Storage probe, only run from an authorized backend/admin environment
 * with existing server-side Supabase credentials. No customer media, no Agent,
 * no billing change, no tokens in output. Do not run on client machines.
 * Fails closed until both non-upsert and cross-bucket copy are proven. */
import {randomUUID,createHash,randomBytes} from "node:crypto";
import {createClient} from "@supabase/supabase-js";
import sharp from "sharp";
import {checkedDirectStorageUrl,DIRECT_STAGING_BUCKET} from "../../src/lib/event-direct-upload";
const url=process.env.NEXT_PUBLIC_SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY;
if(!url||!key||process.env.MONITORIA_DIRECT_STORAGE_PROBE_CONFIRM!=="synthetic-only")
 throw Error("Run only from an authorized server-side environment with explicit synthetic-only confirmation.");
if(process.env.MONITORIA_EVENT_DIRECT_PILOT_ENABLED==="1")throw Error("Disable the pilot before rerunning the Storage probe.");
const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
const probeId=randomUUID();
const path="__direct-upload-probe__/"+probeId+".jpg";
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const synthetic=async()=>sharp(randomBytes(64*64*3),{raw:{width:64,height:64,channels:3}}).jpeg({quality:90}).toBuffer();
const original=await synthetic(),replacement=await synthetic();
const stage=db.storage.from(DIRECT_STAGING_BUCKET),canonical=db.storage.from("event-keyframes");
const state=async(verified_at:string|null)=>{
 const r=await db.from("event_direct_upload_storage_probe").update({verified_at}).eq("id",true).eq("version",1).select("id").single();
 if(r.error||!r.data)throw Error("probe_state_unavailable");
};
const assertDigest=async(bucket:typeof stage,expected:string)=>{
 const r=await bucket.download(path);
 if(r.error||!r.data||hash(new Uint8Array(await r.data.arrayBuffer()))!==expected)throw Error("probe_digest_mismatch");
};
const put=async(ticket:URL,bytes:Buffer,overwrite:boolean)=>{
 const form=new FormData();
 form.append("file",new Blob([new Uint8Array(bytes)],{type:"image/jpeg"}),"probe.jpg");
 form.append("cacheControl","3600");
 return fetch(ticket,{method:"PUT",body:form,headers:{"x-upsert":overwrite?"true":"false"},redirect:"error",signal:AbortSignal.timeout(15000)});
};
let passed=false;
try{
 await state(null);
 const ticket=await stage.createSignedUploadUrl(path,{upsert:false});
 if(ticket.error||!ticket.data||ticket.data.path!==path)throw Error("probe_sign_failed");
 const target=checkedDirectStorageUrl(ticket.data.signedUrl,"upload",path,url);
 const first=await put(target,original,false);await first.body?.cancel();
 if(!first.ok)throw Error("probe_first_upload_failed");
 await assertDigest(stage,hash(original));
 // Explicitly try the hostile header; no non-upsert token may replace an existing object.
 const second=await put(target,replacement,true);await second.body?.cancel();
 if(second.ok)throw Error("probe_overwrite_accepted");
 await assertDigest(stage,hash(original));
 const copied=await stage.copy(path,path,{destinationBucket:"event-keyframes"});
 if(copied.error||!copied.data)throw Error("probe_cross_bucket_copy_failed");
 await assertDigest(canonical,hash(original));
 passed=true;
}finally{
 const cleanup=await Promise.all([stage.remove([path]),canonical.remove([path])]);
 if(cleanup.some(r=>r.error))passed=false;
 // Cleanup must also confirm no objects remain under these two unique probe paths.
 const lists=await Promise.all([stage.list("__direct-upload-probe__",{search:probeId+".jpg"}),canonical.list("__direct-upload-probe__",{search:probeId+".jpg"})]);
 if(lists.some(r=>r.error||r.data?.some(o=>o.name===probeId+".jpg")))passed=false;
 if(passed)await state(new Date().toISOString());
 else {await state(null);throw Error("hosted_storage_probe_failed_closed");}
}
console.log(JSON.stringify({ok:true,syntheticOnly:true,nonUpsertVerified:true,crossBucketCopyVerified:true,cleanupVerified:true}));
