import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const org='00000000-0000-4000-8000-000000000001';
const id='00000000-0000-4000-8000-000000000002';
const usage='00000000-0000-4000-8000-000000000003';
test('late final authorization requires the original posted request and all live gates',async()=>{
 const db=new PGlite();
 try {
  await db.exec(`create schema private;
   create table public.aviso_dispatches(id uuid,organization_id uuid,status text,reason_code text,channel text,credit_usage_event_id uuid,financial_hold_at timestamptz);
   create table private.aviso_gateway_requests(dispatch_id uuid,posted_at timestamptz,request_digest text);
   create table private.aviso_runtime(singleton boolean,delivery_enabled boolean,paid_enabled boolean);
   create table public.assistant_usage_events(id uuid,organization_id uuid,request_key text,status text,reserved_at timestamptz,reservation_expires_at timestamptz);
   create table private.live_context(valid boolean);
   create function private.require_monitoria_service_role() returns void language plpgsql as $$begin return; end$$;
   create function private.aviso_revalidate(uuid) returns boolean language sql as $$select valid from private.live_context$$;
   insert into private.live_context values(true);
   insert into private.aviso_runtime values(true,true,true);
   insert into public.aviso_dispatches values('${id}','${org}','sending',null,'whatsapp','${usage}',now());
   insert into private.aviso_gateway_requests values('${id}',now(),'exact-digest');
   insert into public.assistant_usage_events values('${usage}','${org}','aviso:${id}','reserved',now()-interval '1 minute',now()+interval '9 minutes');`);
  const baseline=readFileSync(new URL('../supabase/migrations/20261016235100_avisos_service_engine_rpcs_off.sql',import.meta.url),'utf8');
  const fn=baseline.match(/create or replace function public\.aviso_gateway_authorize\([\s\S]*?end \$\$;/i)![0];
  await db.exec(fn);
  const allowed=async(digest='exact-digest',tenant=org)=> (await db.query<{ok:boolean}>('select public.aviso_gateway_authorize($1,$2,$3) ok',[id,tenant,digest])).rows[0].ok;
  assert.equal(await allowed(),true);
  await db.exec("update public.aviso_dispatches set status='manual_review',reason_code='ack_unknown'");
  assert.equal(await allowed(),false,'reproduce the caller-timeout race');
  const patch=readFileSync(new URL('../supabase/migrations/20261019221722_aviso_gateway_late_authorization.sql',import.meta.url),'utf8');
  await db.exec(patch);
  assert.equal(await allowed(),true,'original in-flight request can finish');
  assert.equal(await allowed('different'),false);
  assert.equal(await allowed('exact-digest',usage),false);
  for(const status of ['pending','failed','refunded','accepted','delivered']) {
   await db.query('update public.aviso_dispatches set status=$1',[status]);
   assert.equal(await allowed(),false,status);
  }
  await db.exec("update public.aviso_dispatches set status='manual_review',reason_code='other'");
  assert.equal(await allowed(),false);
  await db.exec("update public.aviso_dispatches set reason_code=null");
  assert.equal(await allowed(),false,'NULL reason must fail closed');
  await db.exec("update public.aviso_dispatches set reason_code='ack_unknown'");
  const cases=[
   ["update private.aviso_gateway_requests set posted_at=null","update private.aviso_gateway_requests set posted_at=now()"],
   ["update private.live_context set valid=false","update private.live_context set valid=true"],
   ["update private.aviso_runtime set paid_enabled=false","update private.aviso_runtime set paid_enabled=true"],
   ["update public.assistant_usage_events set status='released'","update public.assistant_usage_events set status='reserved'"],
   ["update public.assistant_usage_events set request_key='foreign'",`update public.assistant_usage_events set request_key='aviso:${id}'`],
   ["update public.assistant_usage_events set reservation_expires_at=now()-interval '1 second'","update public.assistant_usage_events set reservation_expires_at=now()+interval '9 minutes'"],
   ["update public.aviso_dispatches set financial_hold_at=now()+interval '1 minute'","update public.aviso_dispatches set financial_hold_at=now()"],
  ];
  for(const [deny,restore] of cases){
   await db.exec(deny);assert.equal(await allowed(),false,deny);await db.exec(restore);
  }
  // Hold must precede the one durable POST. Restore that ordering after fixtures.
  await db.exec('update private.aviso_gateway_requests set posted_at=now()');
  assert.equal(await allowed(),true);
  await assert.rejects(db.exec(patch),/late_gateway_authorization_patch_mismatch/);
 } finally {await db.close();}
});
