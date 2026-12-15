import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {PGlite} from "@electric-sql/pglite";

const ORG_A="11111111-1111-4111-8111-111111111111";
const ORG_B="22222222-2222-4222-8222-222222222222";
const ORG_C="33333333-3333-4333-8333-333333333333";
const leaseA="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const leaseB="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("cron recovery distributed lease is fenced, expires and selects fair organization batches",async()=>{
 const db=new PGlite();
 try{
  await db.exec("CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;");
  await db.exec(`create table public.event_ingestions(
    id uuid primary key, organization_id uuid not null, status text not null,
    evidence_ready_at timestamptz, updated_at timestamptz not null,
    created_at timestamptz not null, next_retry_at timestamptz,
    processing_lease_expires_at timestamptz
  );`);
  const script=await readFile(new URL("../supabase/migrations/20261112150113_monitoria_recovery_cron_lease.sql",import.meta.url),"utf8");
  await db.exec(script);
  await db.exec(await readFile(new URL("../supabase/migrations/20261215153408_pdv_review_cron_overlap_guard.sql",import.meta.url),"utf8"));
  const acquire=async(token:string,ttl=360)=> (await db.query<{ok:boolean}>(
   "select public.acquire_monitoria_cron_lease('event-recovery',$1::uuid,$2::integer) as ok",[token,ttl]
  )).rows[0]?.ok;
  const release=async(token:string)=> (await db.query<{ok:boolean}>(
   "select public.release_monitoria_cron_lease('event-recovery',$1::uuid) as ok",[token]
  )).rows[0]?.ok;
  assert.equal(await acquire(leaseA),true);
  assert.equal(await acquire(leaseB),false,"overlapping function must skip");
  assert.equal(await release(leaseB),false,"old token must not release active lease");
  assert.equal(await release(leaseA),true);
  assert.equal(await acquire(leaseB),true);
  assert.equal(await acquire(leaseA),false);
  assert.equal(await release(leaseB),true);
  assert.equal(await acquire(leaseA,1),false,"invalid TTL must fail closed");
  await db.query("insert into public.monitoria_cron_leases(name,lease_id,expires_at) values ('event-recovery',$1,now()-interval '1 minute')",[leaseA]);
  assert.equal(await acquire(leaseB),true,"expired lease must recover after worker crash");
  assert.equal(await release(leaseA),false,"stale worker cannot release replacement lease");

  const rows=[
   [ORG_A,1],[ORG_A,2],[ORG_A,3],[ORG_A,4],[ORG_A,5],
   [ORG_B,6],[ORG_C,7],
  ];
  for(const [org,n] of rows){
   const id=`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
   await db.query(`insert into public.event_ingestions
    (id,organization_id,status,evidence_ready_at,updated_at,created_at)
    values($1,$2,'queued',now()-interval '10 minutes',now()-interval '10 minutes',now()-interval '10 minutes'+$3::integer*interval '1 second')`,[id,org,n]);
  }
  const q=await db.query<{organization_id:string}>(`select organization_id from
    public.select_monitoria_recovery_candidates(now()-interval '2 minutes',3)`);
  assert.deepEqual(new Set(q.rows.map(r=>r.organization_id)),new Set([ORG_A,ORG_B,ORG_C]),"first batch should span tenants");

  const q2=await db.query<{organization_id:string}>(`select organization_id from
    public.select_monitoria_recovery_candidates(now()-interval '2 minutes',6)`);
  assert.equal(q2.rows.filter(r=>r.organization_id===ORG_A).length,4);
  assert.equal(q2.rows.length,6);

  const noWork=await db.query(`select * from public.select_monitoria_recovery_candidates(now()-interval '2 minutes',999)`);
  assert.equal(noWork.rows.length,0,"invalid batch must fail closed");

  const permissions=await db.query<{granted:boolean}>(`select has_function_privilege('anon', 'public.acquire_monitoria_cron_lease(text,uuid,integer)', 'EXECUTE') as granted`);
  assert.equal(permissions.rows[0]?.granted,false,"untrusted API roles cannot acquire lease");
  const tableAccess=await db.query<{granted:boolean}>(`select has_table_privilege('authenticated','public.monitoria_cron_leases','SELECT') as granted`);
  assert.equal(tableAccess.rows[0]?.granted,false);
  const claimFiscal=async(name:string,token:string)=>(await db.query<{ok:boolean}>("select public.acquire_monitoria_cron_lease($1,$2::uuid,360) ok",[name,token])).rows[0]!.ok;
  const releaseFiscal=async(name:string,token:string)=>(await db.query<{ok:boolean}>("select public.release_monitoria_cron_lease($1,$2::uuid) ok",[name,token])).rows[0]!.ok;
  assert.equal(await claimFiscal("pdv-legacy-contextual",leaseA),true);
  assert.equal(await claimFiscal("pdv-legacy-contextual",leaseB),false);
  assert.equal(await claimFiscal("pdv-luna-overdue",leaseB),true);
  assert.equal(await releaseFiscal("pdv-legacy-contextual",leaseB),false);
  assert.equal(await releaseFiscal("pdv-legacy-contextual",leaseA),true);
  assert.equal(await claimFiscal("unknown",leaseA),false);
  assert.equal(await releaseFiscal("pdv-luna-overdue",leaseB),true);

 } finally{await db.close();}
});
