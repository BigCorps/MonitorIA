import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {PGlite} from "@electric-sql/pglite";
import {hourlyRollups,scheduledRollup} from "../src/lib/scheduled-rollup";
import {GET} from "../app/api/cron/ai-usage/route";
import {NextRequest} from "next/server";

const migration="20261224011948_scheduled_rollup_guard.sql";
const sql=(file:string)=>readFileSync(file,"utf8");
test("scheduled aggregates commit once, allow retries after failure, and stay private",async()=>{
 const db=new PGlite();
 try{
  await db.exec(`
   create schema private;
   create role service_role bypassrls;
   create role anon;
   create role authenticated;
   grant usage on schema private to service_role;
   create function private.require_monitoria_service_role() returns void language plpgsql as $$
   begin if current_user <> 'service_role' then raise exception 'not authorized'; end if; end$$;
   create table public.calls(task text);
   grant insert,select on public.calls to service_role;
   create function public.rollup_monitoria_agent_health_v2(timestamptz) returns bigint language plpgsql as $$
   begin
     if $1<>date_trunc('hour',now()) then raise exception 'boundary'; end if;
     insert into public.calls values ('health'); return 0;
   end$$;
   create function public.rollup_monitoria_processing_v2(timestamptz) returns bigint language plpgsql as $$
   begin
     insert into public.calls values ('processing');
     if current_setting('test.failure',true)='on' then raise exception 'simulated failure'; end if;
     return 4;
   end$$;
   create function public.refresh_monitoria_ai_usage_rollups(date,date) returns jsonb language plpgsql as $$
   begin
     if $2<>(now() at time zone 'UTC')::date or $2-$1 not in (1,10,11) then raise exception 'invalid dates'; end if;
     insert into public.calls values ('ai');
     return jsonb_build_object('success',true);
   end$$;
  `);
  await db.exec(sql("supabase/migrations/"+migration));
  const run=async(task:string)=>(await db.query<{r:{state:string;result?:unknown}}>(
   'select public.run_monitoria_scheduled_rollup_v1($1) r',[task])).rows[0]!.r;
  for(const role of ["anon","authenticated"]){
   await db.exec("set role "+role);
   await assert.rejects(run("processing"),{code:"42501"});
   await assert.rejects(db.query("select * from private.monitoria_rollup_progress"),{code:"42501"});
   await db.exec("reset role");
  }
  await db.exec("set role service_role");
  await assert.rejects(run("unexpected"),{code:"22023"});
  assert.equal((await run("agent-health")).result,0);
  await db.exec("set test.failure='on'");
  await assert.rejects(run("processing"),/simulated failure/);
  await db.exec("set test.failure='off'");
  assert.equal((await run("agent-health")).state,"already_completed");
  assert.equal((await run("processing")).result,4);
  assert.equal((await run("processing")).state,"already_completed");
  assert.equal((await run("ai-usage")).state,"completed");
  assert.equal((await run("ai-usage")).state,"already_completed");
  assert.deepEqual((await db.query("select task from public.calls order by task")).rows,[{task:"ai"},{task:"health"},{task:"processing"}]);
  await db.exec("update private.monitoria_rollup_progress set slot=slot-interval '1 hour' where task='processing'");
  assert.equal((await run("processing")).state,"completed");
  assert.equal((await db.query("select * from private.monitoria_rollup_progress")).rows.length,3);

  // 16h–22h São Paulo includes the UTC day rollover. Catch up once after it.
  for(const [slot,prior,days] of [
    ["2026-12-23 15:30-03","2026-12-23",11],["2026-12-23 16:30-03","2026-12-23",2],
    ["2026-12-23 21:30-03","2026-12-23",2],["2026-12-23 22:15-03","2026-12-23",2],
    ["2026-12-23 22:30-03","2026-12-23",12],["2026-12-23 23:30-03","2026-12-24",11],
    ["2027-01-01 03:30+00",null,11]
  ]){
    const q=await db.query("select private.monitoria_rollup_days($1,$2) days",[slot,prior]);
    assert.deepEqual(q.rows,[{days}]);
  }
  await db.exec("reset role");
  await db.exec(sql("supabase/rollback/rollback_"+migration));
  await assert.rejects(run("agent-health"),{code:"42883"});
  assert.equal((await db.query("select * from public.calls")).rows.length,4);
 }finally{await db.close();}
});

test("hourly work is sequential and a failure cannot suppress the other job",async()=>{
 let active=0;
 const tasks:string[]=[];
 const db={rpc:async(name:string,{p_task}:{p_task:string})=>{
   assert.equal(name,"run_monitoria_scheduled_rollup_v1");
   tasks.push(p_task);
   active++;
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(active--,1);
   if(p_task==="agent-health")throw Error("transport");
   return {data:{state:"completed",slot:"2026-12-23T20:00:00Z",result:0}};
 }} as unknown as Parameters<typeof hourlyRollups>[0];
 assert.deepEqual(await hourlyRollups(db),{health:"failed",processing:"completed"});
 assert.deepEqual(tasks,["agent-health","processing"]);
 const invalid={rpc:async()=>({data:{state:"completed",result:1}})} as unknown as typeof db;
 assert.equal((await scheduledRollup(invalid,"ai-usage")).state,"failed");
});

test("cron timing separates AI, raw cleanup and the hourly retry without increasing cadence",()=>{
 const crons=JSON.parse(sql("vercel.json")).crons as {path:string;schedule:string}[];
 for(const [job,schedule] of [["ai-usage","9-59/15"],["media-retention","13-59/15"],["event-recovery","*"]]){
  assert.deepEqual(crons.filter(c=>c.path==="/api/cron/"+job).map(c=>c.schedule),[schedule+" * * * *"]);
 }
});

test("AI cron authenticates, skips duplicate work and keeps both month alerts sequential across New Year",async t=>{
 const env={...process.env},fetch=globalThis.fetch;
 t.after(()=>{globalThis.fetch=fetch;process.env=env;});
 process.env.CRON_SECRET="synthetic-unit-test-secret";
 process.env.NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:9973";
 process.env.SUPABASE_SERVICE_ROLE_KEY="synthetic-test";
 const call=(authorized=true)=>GET(new NextRequest("https://monitoria.cam/api/cron/ai-usage",{
  headers:authorized?{authorization:"Bearer "+process.env.CRON_SECRET}:{}
 }));
 const months:string[]=[];
 let state="busy",active=0;
 globalThis.fetch=async(input,init)=>{
  const req=new Request(input,init);
  const url=new URL(req.url);
  assert.equal(url.hostname,"127.0.0.1");
  const args=await req.json();
  if(url.pathname.endsWith("/run_monitoria_scheduled_rollup_v1")){
   assert.deepEqual(args,{p_task:"ai-usage"});
   return Response.json({state,slot:"2027-01-01T00:00:00+00:00",result:{success:true}});
  }
  assert.ok(url.pathname.endsWith("/refresh_monitoria_ai_cost_alerts"));
  months.push(args.p_month);
  active++;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(active--,1);
  return Response.json({ok:true});
 };
 assert.equal((await call(false)).status,401);
 for(state of ["busy","already_completed"])assert.equal((await (await call()).json()).skipped,state);
 assert.deepEqual(months,[]);
 state="completed";
 assert.equal((await call()).status,200);
 assert.deepEqual(months,["2027-01-01","2026-12-01"]);
});
