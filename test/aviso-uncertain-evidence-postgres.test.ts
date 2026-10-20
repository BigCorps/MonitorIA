import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const uid='11111111-1111-4111-8111-111111111111';
const other='11111111-1111-4111-8111-111111111112';
const sid='22222222-2222-4222-8222-222222222222';
const otherSid='77777777-7777-4777-8777-777777777777';
const org='33333333-3333-4333-8333-333333333333';
const dispatch='44444444-4444-4444-8444-444444444444';
const evidence='55555555-5555-4555-8555-555555555555';
const event='66666666-6666-4666-8666-666666666666';
const sql=readFileSync('supabase/migrations/20261020120000_aviso_uncertain_delivery_evidence_access.sql','utf8');
test('unknown provider ACK may open recipient-only evidence without financial settlement or retry',async()=>{
 const db=new PGlite();
 try {
  await db.exec(`create schema auth;create schema private;
   create role anon;create role authenticated;create role service_role;
   create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
   create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',nullif(current_setting('test.sid',true),''))$$;
   create function public.current_session_meets_mfa_policy() returns boolean language sql as $$select current_setting('test.mfa',true)='true'$$;
   create table auth.sessions(id uuid,user_id uuid,not_after timestamptz);
   create table public.organization_members(organization_id uuid,user_id uuid);
   create function private.is_org_member(uuid) returns boolean language sql as $$select exists(select 1 from public.organization_members where organization_id=$1 and user_id=auth.uid())$$;
   create table public.vip_projects(organization_id uuid,status text);
   create table private.aviso_active_context(session_id uuid,user_id uuid,organization_id uuid);
   create table public.aviso_dispatches(id uuid,organization_id uuid,recipient_user_id uuid,evidence_receipt_id uuid,status text,channel text,source_kind text);
   create table private.aviso_outbox(dispatch_id uuid,outcome text,send_started_at timestamptz,evidence_ids uuid[]);
   create table public.events(id uuid,organization_id uuid,deleted_at timestamptz,expires_at timestamptz);
   insert into auth.sessions values('${sid}','${uid}',now()+interval '1 day');
   insert into auth.sessions values('${otherSid}','${other}',now()+interval '1 day');
   insert into public.organization_members values('${org}','${uid}');
   insert into public.vip_projects values('${org}','active');
   insert into public.aviso_dispatches values('${dispatch}','${org}','${uid}','${evidence}','manual_review','whatsapp','intelligent');
   insert into private.aviso_outbox values('${dispatch}','unknown',now(),array['${event}'::uuid]);
   insert into public.events values('${event}','${org}',null,now()+interval '1 day');
   select set_config('test.uid','${uid}',false),set_config('test.sid','${sid}',false),set_config('test.mfa','true',false);`);
  const dashboard=readFileSync('supabase/migrations/20261017010027_dashboard_canonical_context.sql','utf8');
  await db.exec(dashboard);
  const baseline=readFileSync('supabase/migrations/20261016235000_avisos_dispatch_outbox_evidence_off.sql','utf8');
  const match=baseline.match(/create or replace function public\.aviso_evidence_receipt\([\s\S]*?end \$\$;/i);
  assert.ok(match,'canonical evidence function present');
  await db.exec(match[0]);
  const context=async()=> (await db.query<{r:{organizationId:string|null;variant:string|null}}>(`select public.current_dashboard_context('${evidence}') r`)).rows[0].r;
  const receipt=async()=> (await db.query<{r:{eventIds:string[]}|null}>(`select public.aviso_evidence_receipt('${evidence}','${org}') r`)).rows[0].r;
  assert.equal((await context()).organizationId,null,'baseline reproduces 404 routing');
  assert.equal(await receipt(),null,'baseline reproduces evidence 404');
  await db.exec(sql);
  assert.equal((await context()).organizationId,org);
  assert.equal((await context()).variant,'vip');
  assert.deepEqual((await receipt())?.eventIds,[event]);
  await assert.rejects(db.exec(sql),/aviso_evidence_readonly_predicate_mismatch/);
  const denied=[
   [`update private.aviso_outbox set outcome='rejected'`,`update private.aviso_outbox set outcome='unknown'`],
   [`update private.aviso_outbox set send_started_at=null`,`update private.aviso_outbox set send_started_at=now()`],
   [`update public.aviso_dispatches set status='failed'`,`update public.aviso_dispatches set status='manual_review'`],
   [`update public.aviso_dispatches set channel='push'`,`update public.aviso_dispatches set channel='whatsapp'`],
   [`update public.events set expires_at=now()-interval '1 second'`,`update public.events set expires_at=now()+interval '1 day'`],
   [`update public.events set deleted_at=now()`,`update public.events set deleted_at=null`],
  ];
  for(const [block,restore] of denied){
   await db.exec(block);
   if(block.includes('expires_at')||block.includes('deleted_at')){
    assert.equal(await receipt(),null,block);
   }else{
    assert.equal((await context()).organizationId,null,block);
    assert.equal(await receipt(),null,block);
   }
   await db.exec(restore);
  }
  await db.exec(`insert into public.organization_members values('${org}','${other}')`);
  await db.exec(`select set_config('test.uid','${other}',false),set_config('test.sid','${otherSid}',false)`);
  assert.equal((await context()).organizationId,null);
  assert.equal(await receipt(),null);
  await db.exec(`select set_config('test.uid','${uid}',false),set_config('test.sid','${sid}',false)`);
  for (const [block,restore] of [
   [`select set_config('test.sid','',false)`,`select set_config('test.sid','${sid}',false)`],
   [`update auth.sessions set not_after=now()-interval '1 second' where id='${sid}'`,`update auth.sessions set not_after=now()+interval '1 day' where id='${sid}'`],
   [`delete from public.organization_members where user_id='${uid}'`,`insert into public.organization_members values('${org}','${uid}')`],
  ]) {
   await db.exec(block);
   if (block.includes('test.sid') || block.includes('auth.sessions')) await assert.rejects(context,/authentication_required/);
   else assert.equal((await context()).organizationId,null);
   assert.equal(await receipt(),null);
   await db.exec(restore);
  }
  assert.equal((await db.query<{r:unknown}>(`select public.aviso_evidence_receipt('${evidence}','${otherSid}') r`)).rows[0].r,null);
  await db.exec(`select set_config('test.uid','${uid}',false),set_config('test.sid','${sid}',false),set_config('test.mfa','false',false)`);
  await assert.rejects(context,/authentication_required/);
  assert.equal(await receipt(),null);
 } finally { await db.close(); }
});
test('no provider call, receipt mutation, credit settlement or relaxed authentication',()=>{
 assert.doesNotMatch(sql,/update\s+(?:public\.aviso_dispatches|private\.aviso_outbox|public\.assistant_usage_events)|net\.http|http_post|provider_message_id/i);
 assert.match(sql,/recipient|membership|MFA|session/i);
 assert.match(sql,/send_started_at is not null/);
 assert.match(sql,/outcome='unknown'/);
});
