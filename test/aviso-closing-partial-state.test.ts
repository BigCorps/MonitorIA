import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

test('confirmed closing accepts a partially open barrier and preserves evidence safeguards', async () => {
 const db = new PGlite();
 const id = (n: number) => `${String(n).padStart(8,'0')}-1111-4111-8111-111111111111`;
 const [org,site,camera,session,event,entity,outcome] = [1,2,3,4,5,6,7].map(id);
 try {
  await db.exec(`create schema private;
   create function private.require_monitoria_service_role() returns void language plpgsql as $$ begin return; end $$;
   create table private.aviso_runtime(singleton boolean,delivery_enabled boolean);insert into private.aviso_runtime values(true,true);
   create table public.intelligent_alerts(id uuid default gen_random_uuid(),organization_id uuid,site_id uuid,camera_id uuid,alert_code text,severity text,status text,dedupe_key text,title text,summary text,confidence numeric,reason text,threshold jsonb,recommendation text,condition jsonb,evidence_event_ids uuid[],source_entity_type text,source_entity_id uuid,observed_at timestamptz,first_observed_at timestamptz,last_observed_at timestamptz,last_evaluated_at timestamptz,created_at timestamptz,updated_at timestamptz,unique(organization_id,dedupe_key));
   create table public.operational_session_outcomes(id uuid,session_id uuid,organization_id uuid,outcome_code text,confidence numeric,evidence_event_ids uuid[],created_at timestamptz);
   create table public.operational_sessions(id uuid,organization_id uuid,site_id uuid,camera_id uuid,outcome_code text,session_type text,status text);
   create table public.cameras(id uuid,organization_id uuid,site_id uuid,session_min_confidence numeric,source_kind text,operational_sessions_enabled boolean);
   create table public.intelligent_alert_settings(organization_id uuid,enabled boolean,minimum_confidence numeric);
   create table public.visual_state_transitions(entity_id uuid,event_id uuid,organization_id uuid,camera_id uuid,site_id uuid,occurred_at timestamptz,from_state text,to_state text,transition_kind text,confidence numeric);
   create table public.camera_visual_entities(id uuid,organization_id uuid,camera_id uuid,enabled boolean,primary_operational_marker boolean,entity_type text,min_confidence numeric);
   create table public.events(id uuid,organization_id uuid,camera_id uuid,operational_session_id uuid,deleted_at timestamptz,expires_at timestamptz);
   create table public.aviso_rules(organization_id uuid,source_kind text,alert_code text,status text,camera_scope text,camera_id uuid,activated_at timestamptz,created_at timestamptz);
   insert into public.operational_session_outcomes values('${outcome}','${session}','${org}','establishment_closed',0.85,array['${event}'::uuid],now());
   insert into public.operational_sessions values('${session}','${org}','${site}','${camera}','establishment_closed','closing_procedure','completed');
   insert into public.cameras values('${camera}','${org}','${site}',0.65,'live_camera',true);
   insert into public.intelligent_alert_settings values('${org}',true,0.65);
   insert into public.visual_state_transitions values('${entity}','${event}','${org}','${camera}','${site}',now(),'partially_open','closed','visible_transition',0.89);
   insert into public.camera_visual_entities values('${entity}','${org}','${camera}',true,true,'access_barrier',0.65);
   insert into public.events values('${event}','${org}','${camera}','${session}',null,now()+interval '1 day');
   insert into public.aviso_rules values('${org}','intelligent','establishment_closed','active','camera','${camera}',now()-interval '1 hour',now()-interval '1 hour');
  `);
  await db.exec(readFileSync(new URL('./fixtures/aviso-closing-bridge-before.sql',import.meta.url),'utf8'));
  const count = async () => (await db.query<{value:number}>('select private.aviso_materialize_closings(50) as value')).rows[0].value;
  assert.equal(await count(),0,'reproduces yesterday: confirmed closing excluded');
  await db.exec(readFileSync(new URL('../supabase/migrations/20261024140647_aviso_closing_partial_state.sql',import.meta.url),'utf8'));
  assert.equal(await count(),1,'same confirmed evidence now creates the alert');
  assert.equal(await count(),0,'same session never creates a duplicate');
  for (const [mutation,label] of [
   ["update visual_state_transitions set transition_kind='initial_observation'",'initial closed observation'],
   ["update visual_state_transitions set transition_kind='visible_transition',confidence=0.2",'low confidence'],
   ["update visual_state_transitions set confidence=0.89,to_state='partially_open'",'not fully closed'],
   ["update visual_state_transitions set to_state='closed',organization_id='"+id(99)+"'",'foreign evidence'],
  ]) {
   await db.exec('truncate public.intelligent_alerts;'+mutation);
   assert.equal(await count(),0,label);
  }
 } finally { await db.close(); }
});
