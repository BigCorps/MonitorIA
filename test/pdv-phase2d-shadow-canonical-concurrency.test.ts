import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {canonicalDefinitions,seed,fixture,worker,gallery,sha,q,json,id} from "./fixtures/phase2d-shadow-canonical-harness";

function docker(args:string[],input=""):Promise<string>{
 return new Promise((resolve,reject)=>{
  const p=spawn("docker",args,{stdio:["pipe","pipe","pipe"]});
  let out="",err="";p.stdout.on("data",b=>{out+=b;});p.stderr.on("data",b=>{err+=b;});
  p.on("error",reject);p.stdin.on("error",reject);p.on("close",code=>code===0?resolve(out.trim()):reject(new Error(err)));
  p.stdin.end(input);
 });
}
test("2D canonical candidate: native independent transactions, contention, revocation and clock",{skip:process.env.MONITORIA_TEST_DOCKER!=="true",timeout:180000},async()=>{
 const name="monitoria-2d-canon-"+process.pid+"-"+id().slice(0,8);
 const args=["exec","-i",name,"psql","-X","-U","postgres","-v","ON_ERROR_STOP=1","-qtAX"];
 const sql=(s:string)=>docker(args,s),f=seed();
 async function whileLocked(statement:string,body:()=>Promise<void>){
  const p=spawn("docker",args,{stdio:["pipe","pipe","pipe"]});
  let buffer="",err="",failed=false;p.stderr.on("data",b=>{err+=b;});p.stdin.on("error",e=>{err+=String(e);});
  const exited=new Promise<number|null>((resolve,reject)=>{p.on("error",reject);p.on("close",resolve);});
  try{
   await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("lock timeout")),20000);
    p.stdout.on("data",b=>{buffer+=b;if(buffer.includes("LOCK_HELD")){clearTimeout(timer);resolve();}});
    p.on("error",reject);p.on("close",()=>{clearTimeout(timer);reject(Error(err||"session exited"));});
    p.stdin.write("BEGIN;\n"+statement+";\n\\echo LOCK_HELD\n");
   });
   await body();
  }catch(e){failed=true;throw e;}finally{
   p.stdin.end("ROLLBACK;\n\\q\n");
   try{assert.equal(await exited,0,err);}catch(e){if(!failed)throw e;}
  }
 }
 try{
  await docker(["run","--detach","--rm","--network","none","--name",name,"-e","POSTGRES_HOST_AUTH_METHOD=trust","postgres:17-alpine"]);
  let ready=false;for(let i=0;i<30;i++){try{await docker(["exec",name,"pg_isready","-U","postgres","-h","127.0.0.1"]);ready=true;break;}catch{await new Promise(r=>setTimeout(r,500));}}
  assert.ok(ready);
  await sql(fixture("phase2d-shadow-canonical-schema.sql")+"\n"+canonicalDefinitions()+"\n"+fixture("phase2d-shadow-canonical-candidate.sql")+"\n"+f.sql);
  const raw=await sql("SET ROLE service_role; SELECT public.phase2d_shadow_candidate_snapshot("+q(f.clip)+");");
  assert.ok(raw,"canonical synthetic snapshot unavailable under service_role");
  const snapshot=JSON.parse(raw);assert.equal(snapshot.anchorZoneId,f.anchor);assert.equal(snapshot.effectiveZoneId,f.active);assert.equal(snapshot.analysisZoneId,f.analysis);
  const window=new Date(Date.now()+600000).toISOString();
  await sql("INSERT INTO public.phase2d_shadow_candidate_job(id,clip_id,worker_fingerprint,expected_snapshot,not_before,expires_at) VALUES("+[q(f.job),q(f.clip),q(worker),json(snapshot),"now()-interval '1 minute'",q(window)].join(",")+");");
  const source=await sql("SELECT to_jsonb(c) FROM public.pdv_sale_clips c");
  const call=(action:string,request:string,lease:string,opts:{until?:string;complete?:boolean;clock?:string;prefix?:string}={})=>
   sql((opts.prefix??"")+"SET ROLE service_role; SELECT public.phase2d_shadow_candidate_transition("+[
    q(action),q(f.job),q(worker),q(request),q(lease),opts.clock??"clock_timestamp()+interval '25 seconds'",q(window),json(snapshot),opts.until?q(opts.until):"NULL",
    opts.complete?json(gallery):"NULL",opts.complete?q(sha):"NULL",opts.complete?"12000":"NULL"].join(",") + ")->>'state';");
  for(const statement of ["SELECT id FROM public.pdv_sale_clips FOR UPDATE","UPDATE public.agent_pdv_modules SET paused=true","UPDATE public.camera_subscriptions SET status='suspended'","UPDATE public.agent_pdv_receipts SET revision=2","SELECT pg_advisory_xact_lock(hashtextextended("+q(f.ca)+",0))"])
   await whileLocked(statement,async()=>assert.equal(await call("claim",id(),id()),"",statement));
  // Transaction's now() predates request expiry, while the wall clock doesn't.
  assert.equal(await call("claim",id(),id(),{clock:"transaction_timestamp()+interval '100 milliseconds'",prefix:"BEGIN; SELECT pg_sleep(0.25);\n"}),"");
  const pairs=Array.from({length:8},()=>({nonce:id(),lease:id()}));
  const outcomes=await Promise.all(pairs.map(p=>call("claim",p.nonce,p.lease)));
  assert.equal(outcomes.filter(x=>x==="granted").length,1);
  const winner=pairs[outcomes.indexOf("granted")]!;
  assert.equal(await call("complete",id(),winner.lease,{complete:true}),"");
  const until=new Date(Date.now()+45000).toISOString();
  await whileLocked("UPDATE public.camera_subscriptions SET status='suspended'",async()=>assert.equal(await call("seal",winner.nonce,winner.lease,{until}),""));
  await sql("UPDATE public.pdv_temporal_gates SET enabled=false;");
  assert.equal(await call("seal",winner.nonce,winner.lease,{until}),"");
  await sql("UPDATE public.pdv_temporal_gates SET enabled=true;");
  const seals=await Promise.all(Array.from({length:8},()=>call("seal",winner.nonce,winner.lease,{until})));
  assert.equal(seals.filter(x=>x==="delivered").length,1);
  await whileLocked("UPDATE public.agent_pdv_receipts SET revision=2",async()=>assert.equal(await call("complete",id(),winner.lease,{complete:true}),""));
  const finish=await Promise.all([call("complete",id(),winner.lease,{complete:true}),call("revoke",id(),id())]);
  assert.equal(finish.filter(x=>x==="verified"||x==="revoked").length,1);
  assert.equal(await call("complete",id(),winner.lease,{complete:true}),"");
  assert.equal(await sql("SELECT to_jsonb(c) FROM public.pdv_sale_clips c"),source);
  assert.equal(await sql("SELECT has_function_privilege('anon','public.phase2d_shadow_candidate_snapshot(uuid)','EXECUTE'),has_function_privilege('authenticated','public.phase2d_shadow_candidate_transition(text,uuid,text,uuid,uuid,timestamptz,timestamptz,jsonb,timestamptz,jsonb,text,integer)','EXECUTE');"),"f|f");
 }finally{await docker(["rm","--force",name]).catch(()=>{});}
});
