// Isolated only. No connection string or production data.
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const db = new PGlite();
const ddl = await readFile(new URL("verify-cost-indexes.sql",import.meta.url),"utf8");
const queries = [
  "select id from analysis_jobs job where organization_id='00000000-0000-4000-8000-000000000001' and camera_id='00000000-0000-4000-8000-000000000002' and  started_at>=date_trunc('month',now()) and started_at<date_trunc('month',now())+interval '1 month' and jsonb_path_exists(coalesce(job.model_chain,'[]'::jsonb),'$[*] ? (@.role == \"verifier\" || @.role == \"escalation\")')",
  "select sum(estimated_cost_usd) from usage_events where organization_id='00000000-0000-4000-8000-000000000001' and camera_id='00000000-0000-4000-8000-000000000002' and  created_at>=date_trunc('month',now()) and created_at<date_trunc('month',now())+interval '1 month' and coalesce(metadata->>'role','')<>'ab_candidate'",
  "select avg(estimated_cost_usd) from usage_events where organization_id='00000000-0000-4000-8000-000000000001' and camera_id='00000000-0000-4000-8000-000000000002' and  created_at>=now()-interval '30 days' and metadata->>'role' in ('verifier','escalation')"
];
try {
 await db.exec(`
 create table public.analysis_jobs(id bigint primary key,organization_id uuid,camera_id uuid,started_at timestamptz,model_chain jsonb);
 create table public.usage_events(organization_id uuid,camera_id uuid,created_at timestamptz,metadata jsonb,estimated_cost_usd numeric);
 create index analysis_jobs_camera_time_idx on analysis_jobs(camera_id,started_at desc);
 create index analysis_jobs_org_idx on analysis_jobs(organization_id);
 create index usage_events_org_time_idx on usage_events(organization_id,created_at desc);
 create index usage_events_camera_idx on usage_events(camera_id);
 insert into analysis_jobs select i,('00000000-0000-4000-8000-'||lpad((1+i%4)::text,12,'0'))::uuid,
 ('00000000-0000-4000-8000-'||lpad((2+i%16)::text,12,'0'))::uuid,
 now()-(i%43)*interval '1 day',jsonb_build_array(jsonb_build_object('role',
 case when i%13=0 then 'verifier' when i%19=0 then 'escalation' when i%5=0 then 'ab_candidate' else 'primary' end))
 from generate_series(1,32000) i;
 insert into usage_events select organization_id,camera_id,started_at,model_chain->0,id%31*0.00001 from analysis_jobs;
 `);
 const snapshot=async()=>{
   await db.exec("vacuum analyze analysis_jobs");
   await db.exec("vacuum analyze usage_events");
   const out=[];
   for(const query of queries){
     const rows=(await db.query(query)).rows;
     assert.ok(rows.length && Object.values(rows[0])[0]!=null);
     const plan=(await db.query("explain (analyze,buffers,format json) "+query)).rows[0]["QUERY PLAN"][0].Plan;
     out.push({rows:rows.map(r=>JSON.stringify(r)).sort(),scan:plan["Node Type"],blocks:plan["Shared Hit Blocks"]+plan["Shared Read Blocks"]});
   }
   return out;
 };
 const before=await snapshot();
 await db.exec(ddl.replaceAll("INDEX CONCURRENTLY","INDEX"));
 const after=await snapshot();
 assert.deepEqual(after.map(x=>x.rows),before.map(x=>x.rows));
 console.table(before.map((x,i)=>({before:x.blocks,after:after[i].blocks,rows:x.rows.length})));
} finally {await db.close();}
