import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";

// Uses the existing MonitorIA disposable Docker test profile. Never connects to
// a supplied DSN, production database, API or Storage. Only synthetic IDs.
function docker(args:string[],input=""):Promise<string>{
 return new Promise((resolve,reject)=>{
  const child=spawn("docker",args,{stdio:["pipe","pipe","pipe"]});
  let out="",err="";
  child.stdout.on("data",b=>{out+=b;});
  child.stderr.on("data",b=>{err+=b;});
  child.on("error",reject);
  child.stdin.on("error",reject);
  child.on("close",code=>code===0?resolve(out.trim()):reject(new Error(err)));
  child.stdin.end(input);
 });
}
const uuid=()=>randomUUID();
const quote=(s:string)=>"'"+s.replaceAll("'","''")+"'";
const json=(x:unknown)=>quote(JSON.stringify(x))+"::jsonb";

test("2D shadow lease: independent PostgreSQL sessions fail closed, no canonical writes",{
 skip:process.env.MONITORIA_TEST_DOCKER!=="true",timeout:180_000,
},async()=>{
 const name="monitoria-2d-shadow-"+process.pid+"-"+uuid().slice(0,8);
 const args=["exec","-i",name,"psql","-X","-U","postgres","-v","ON_ERROR_STOP=1","-qtAX"];
 const sql=(s:string)=>docker(args,s);
 const id=uuid(),source=uuid(),worker="a".repeat(64),sha="b".repeat(64);
 const scope={organization_id:uuid(),camera_id:uuid(),agent_id:uuid(),zone_id:uuid(),analysis_zone_id:uuid(),branch_code:"1",terminal_id:"1",local_module_id:uuid(),sale_id:"synthetic",provider:"syndata",part_index:0,part_count:1,actual_duration_seconds:60,requested_start_at:"2026-01-01T00:00:00Z",requested_end_at:"2026-01-01T00:01:00Z"};
 const gallery={version:1,videoSha256:sha,frames:["start","middle","end"].map((role,i)=>({role,offsetMs:i*29000,sha256:"c".repeat(64),byteSize:2048}))};
 const call=(action:string,request:string,lease:string,manifest:unknown=null,sc:unknown=scope,fp=worker)=>
  sql("SET ROLE service_role; SELECT result_state FROM public.phase2d_lab_transition("+[quote(action),quote(id),quote(source),json(sc),quote(fp),quote(request),quote(lease),manifest===null?"NULL":json(manifest)].join(",")+");");
 const reset=()=>sql("UPDATE public.phase2d_lab_job SET state='pending',claim_request_id=NULL,lease_id=NULL,lease_until=NULL,delivered_at=NULL,url_until=NULL,result_request_id=NULL,verified_at=NULL,revoked_at=NULL,expires_at=clock_timestamp()+interval '10 minutes'; UPDATE public.phase2d_lab_authority SET allowed=true,scope="+json(scope)+",expires_at=clock_timestamp()+interval '1 hour';");
 // An interactive independent session holds a lock until release, using a
 // sentinel to prove the competing call starts only after the row is locked.
 async function whileLocked(statement:string,body:()=>Promise<void>){
  const child=spawn("docker",args,{stdio:["pipe","pipe","pipe"]});
  let buffer="",stderr="",primaryFailure=false;
  child.stdin.on("error",e=>{stderr+=String(e);});
  const exited=new Promise<number|null>((resolve,reject)=>{
   child.on("error",reject); child.on("close",resolve);
  });
  child.stderr.on("data",b=>{stderr+=b;});
  try{
   const locked=new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("lock sentinel timeout")),20000);
    child.stdout.on("data",b=>{buffer+=b;if(buffer.includes("LOCK_HELD")){clearTimeout(timer);resolve();}});
    child.on("error",e=>{clearTimeout(timer);reject(e);});
    child.on("close",()=>{clearTimeout(timer);reject(new Error(stderr||"lock session exited"));});
   });
   child.stdin.write("BEGIN;\n"+statement+";\n\\echo LOCK_HELD\n");
   await locked;
   await body();
  }catch(error){primaryFailure=true;throw error;}finally{
   child.stdin.end("ROLLBACK;\n\\q\n");
   try{assert.equal(await exited,0,stderr);}catch(error){if(!primaryFailure)throw error;}
  }
 }
 try{
  await docker(["run","--detach","--rm","--network","none","--name",name,"-e","POSTGRES_HOST_AUTH_METHOD=trust","postgres:17-alpine"]);
  let ready=false;
  for(let i=0;i<30;i++){
   try{await docker(["exec",name,"pg_isready","-U","postgres","-h","127.0.0.1"]);ready=true;break;}
   catch{await new Promise(r=>setTimeout(r,500));}
  }
  assert.ok(ready,"disposable PG did not start");
  await sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;\n"+readFileSync(new URL("./fixtures/phase2d-shadow-lease-prototype.sql",import.meta.url),"utf8"));
  await sql("INSERT INTO public.phase2d_lab_sources VALUES("+[quote(source),json(scope),quote(sha),"12000",json(gallery),"true","true","clock_timestamp()+interval '1 hour'"].join(",")+"); INSERT INTO public.phase2d_lab_authority VALUES("+[quote(source),json(scope),"true","clock_timestamp()+interval '1 hour'"].join(",")+"); INSERT INTO public.phase2d_lab_job(id,source_id,scope,worker_fingerprint,expected_sha256,expected_bytes,expected_gallery,expected_source_expiry,expires_at) VALUES("+[quote(id),quote(source),json(scope),quote(worker),quote(sha),"12000",json(gallery),"(SELECT expires_at FROM public.phase2d_lab_sources)","clock_timestamp()+interval '10 minutes'"].join(",")+");");
  const original=await sql("SELECT to_jsonb(c) FROM public.phase2d_lab_sources c;");
  assert.equal(await sql("SELECT has_table_privilege('anon','public.phase2d_lab_job','SELECT'),has_function_privilege('authenticated','public.phase2d_lab_transition(text,uuid,uuid,jsonb,text,uuid,uuid,jsonb)','EXECUTE');"),"f|f");
  await assert.rejects(sql("INSERT INTO public.phase2d_lab_job(id,source_id,scope,worker_fingerprint,expected_sha256,expected_bytes,expected_gallery,expected_source_expiry,expires_at) SELECT "+quote(uuid())+",source_id,scope,worker_fingerprint,expected_sha256,expected_bytes,expected_gallery,expected_source_expiry,expires_at FROM public.phase2d_lab_job;"),/duplicate key/);
  for(const field of ["organization_id","camera_id","agent_id","zone_id","analysis_zone_id","branch_code","terminal_id","local_module_id","sale_id","provider","requested_start_at","requested_end_at","part_index","part_count","actual_duration_seconds"]){
   assert.equal(await call("claim",uuid(),uuid(),null,{...scope,[field]:"wrong"}),"",field);
  }
  assert.equal(await call("claim",uuid(),uuid(),null,scope,"d".repeat(64)),"");
  await whileLocked("SELECT id FROM public.phase2d_lab_sources FOR UPDATE",async()=>assert.equal(await call("claim",uuid(),uuid()),""));
  await whileLocked("UPDATE public.phase2d_lab_authority SET allowed=false",async()=>assert.equal(await call("claim",uuid(),uuid()),""));
  await whileLocked("SELECT id FROM public.phase2d_lab_job FOR UPDATE",async()=>assert.equal(await call("claim",uuid(),uuid()),""));
  await sql("UPDATE public.phase2d_lab_sources SET content_sha256="+quote("d".repeat(64)));
  assert.equal(await call("claim",uuid(),uuid()),"");
  await sql("UPDATE public.phase2d_lab_sources SET content_sha256="+quote(sha));
  await sql("UPDATE public.phase2d_lab_authority SET allowed=false");
  assert.equal(await call("claim",uuid(),uuid()),"");
  await sql("UPDATE public.phase2d_lab_authority SET allowed=true");
  // Distinct sessions race; exactly one gets a capability.
  const attempts=Array.from({length:8},()=>({request:uuid(),lease:uuid()}));
  const outcomes=await Promise.all(attempts.map(a=>call("claim",a.request,a.lease)));
  assert.equal(outcomes.filter(x=>x==="granted").length,1);
  const winner=attempts[outcomes.indexOf("granted")]!;
  const deliver={urlUntil:new Date(Date.now()+45_000).toISOString()};
  assert.equal(await call("complete",uuid(),winner.lease,gallery),""); // grant not sealed
  assert.equal(await call("seal",uuid(),winner.lease,deliver),""); // wrong claim proof
  assert.equal(await call("seal",winner.request,winner.lease,{urlUntil:new Date(Date.now()+120_000).toISOString()}),"");
  await whileLocked("UPDATE public.phase2d_lab_authority SET allowed=false",async()=>assert.equal(await call("seal",winner.request,winner.lease,deliver),""));
  await sql("UPDATE public.phase2d_lab_authority SET allowed=false");
  assert.equal(await call("seal",winner.request,winner.lease,deliver),"");
  await sql("UPDATE public.phase2d_lab_authority SET allowed=true");
  const seals=await Promise.all(Array.from({length:8},()=>call("seal",winner.request,winner.lease,deliver)));
  assert.equal(seals.filter(x=>x==="delivered").length,1);
  assert.equal(await call("seal",winner.request,winner.lease,deliver),"");
  assert.equal(await call("claim",winner.request,winner.lease),"");
  assert.equal(await call("complete",winner.request,winner.lease,gallery),"");
  assert.equal(await call("complete",uuid(),uuid(),gallery),"");
  assert.equal(await call("complete",uuid(),winner.lease,{...gallery,videoSha256:"e".repeat(64)}),"");
  await whileLocked("SELECT id FROM public.phase2d_lab_sources FOR UPDATE",async()=>assert.equal(await call("complete",uuid(),winner.lease,gallery),""));
  await whileLocked("UPDATE public.phase2d_lab_authority SET allowed=false",async()=>assert.equal(await call("complete",uuid(),winner.lease,gallery),""));
  await sql("UPDATE public.phase2d_lab_authority SET allowed=false");
  assert.equal(await call("complete",uuid(),winner.lease,gallery),"");
  await sql("UPDATE public.phase2d_lab_authority SET allowed=true");
  await sql("UPDATE public.phase2d_lab_sources SET byte_size=12001");
  assert.equal(await call("complete",uuid(),winner.lease,gallery),"");
  await sql("UPDATE public.phase2d_lab_sources SET byte_size=12000");
  const final=await Promise.all([call("complete",uuid(),winner.lease,gallery),call("revoke",uuid(),uuid())]);
  assert.equal(final.filter(x=>x==="verified"||x==="revoked").length,1);
  assert.equal(await call("complete",uuid(),winner.lease,gallery),"");
  assert.equal(await call("claim",uuid(),uuid()),"");
  await reset();
  await sql("UPDATE public.phase2d_lab_authority SET expires_at=clock_timestamp()-interval '1 second'");
  assert.equal(await call("claim",uuid(),uuid()),"");
  await reset();
  await sql("UPDATE public.phase2d_lab_job SET expires_at=clock_timestamp()+interval '500 milliseconds'");
  assert.equal(await call("claim",uuid(),uuid()),""); // less than one-minute safety margin
  await reset();
  const newLease=uuid();
  const newRequest=uuid();
  assert.equal(await call("claim",newRequest,newLease),"granted");
  assert.equal(await call("seal",newRequest,newLease,{urlUntil:new Date(Date.now()+45_000).toISOString()}),"delivered");
  await sql("UPDATE public.phase2d_lab_job SET lease_until=clock_timestamp()-interval '1 second'");
  assert.equal(await call("complete",uuid(),newLease,gallery),"");
  assert.equal(await sql("SELECT to_jsonb(c) FROM public.phase2d_lab_sources c;"),original);
 }finally{await docker(["rm","--force",name]).catch(()=>{});}
});
