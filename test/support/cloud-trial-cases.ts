/** Run identically in PGlite and disposable native PostgreSQL17. Synthetic IDs only. */
export const cloudTrialCases = `
do $$
declare v_org uuid;v_user uuid;v_site uuid;v_camera uuid;v_agent uuid;v_trial uuid;
 r jsonb;plan jsonb;paired jsonb;result jsonb;v_started timestamptz;v_count integer;v_mode text;v_n integer;
begin
 for v_n in 1..2 loop
  v_org:=case when v_n=1 then '00000000-0000-4000-8000-000000000010'::uuid else '00000000-0000-4000-8000-000000000020'::uuid end;
  v_user:=case when v_n=1 then '00000000-0000-4000-8000-000000000001'::uuid else '00000000-0000-4000-8000-000000000002'::uuid end;
  v_site:=case when v_n=1 then '00000000-0000-4000-8000-000000000100'::uuid else '00000000-0000-4000-8000-000000000200'::uuid end;
  if v_n=2 then update public.organization_members set role='admin' where organization_id=v_org and user_id=v_user;end if;
  v_camera:=gen_random_uuid();v_trial:=gen_random_uuid();
  perform set_config('test.role','service_role',false);perform set_config('test.require_mfa','false',false);
  r:=public.request_cloud_assisted_onboarding(v_user,v_site,'cloud_assisted','rtsp',gen_random_uuid());
  perform public.manage_cloud_assisted_onboarding((r->>'id')::uuid,'00000000-0000-4000-8000-000000000003',0,'diagnose');
  plan:=public.manage_cloud_assisted_onboarding((r->>'id')::uuid,'00000000-0000-4000-8000-000000000003',1,'prepare',null,null,null,repeat(v_n::text,64));
  select agent_id into v_agent from public.consume_agent_pairing_code(repeat(v_n::text,64),'Synthetic cloud',repeat('a',64),'linux','x64','1.0.5','{}') limit 1;
  update public.agents set status='online',last_heartbeat_at=now() where id=v_agent;
  insert into public.cameras(id,organization_id,site_id,name,status,pairing_status,analysis_plan_code) values(v_camera,v_org,(plan->>'connectionSiteId')::uuid,'Synthetic cloud','online','paired','basic');
  insert into public.agent_cameras values(v_agent,v_camera,true,now());
  insert into public.camera_profiles(organization_id,camera_id,version,is_active) values(v_org,v_camera,1,true);
  perform public.manage_cloud_assisted_onboarding((r->>'id')::uuid,'00000000-0000-4000-8000-000000000003',2,'bind',v_agent,v_camera,null,null,true);
  insert into public.storage_assets values(v_org,v_camera,'ready',null,'analysis_frame',now());
  perform public.manage_cloud_assisted_onboarding((r->>'id')::uuid,'00000000-0000-4000-8000-000000000003',3,'validate');
  if v_n=1 then
   insert into public.trial_runs(id,organization_id,camera_id,agent_id,started_by,status,selected_plan_code) values(v_trial,v_org,v_camera,v_agent,v_user,'ready','standard');
  else
   insert into public.trial_runs(id,organization_id,started_by,status,trial_mode,selected_plan_code,duration_minutes,max_cameras) values(v_trial,v_org,v_user,'ready','sales_assisted','basic',60,6);
   insert into public.trial_run_cameras(trial_run_id,organization_id,camera_id,agent_id,selected_plan_code,status) values(v_trial,v_org,v_camera,v_agent,'intensive','ready');
  end if;
  insert into public.billing_accounts(organization_id) values(v_org);
  if exists(select 1 from public.trial_runs where id=v_trial and capture_started_at is not null) then raise exception 'Clock started before explicit confirmation';end if;
  -- Current MFA policy must win over a still-valid AAL1 session.
  perform set_config('test.user',v_user::text,false);perform set_config('test.role','authenticated',false);
  perform set_config('test.require_mfa','true',false);perform set_config('test.aal','aal1',false);
  begin
   if v_n=1 then perform public.start_monitoria_trial(v_org);else perform public.start_sales_monitoria_trial(v_org);end if;
   raise exception 'Unexpected MFA bypass';
  exception when others then if sqlerrm not in ('service_role_required','mfa_required','not_authorized') then raise;end if;end;
  if exists(select 1 from public.trial_runs where id=v_trial and status='running') then raise exception 'MFA failure changed trial';end if;
  perform set_config('test.aal','aal2',false);
  -- A valid canonical heartbeat alone does not allow start after evidence loss.
  update public.storage_assets set deleted_at=now() where camera_id=v_camera;
  begin
   if v_n=1 then perform public.start_monitoria_trial(v_org);else perform public.start_sales_monitoria_trial(v_org);end if;
   raise exception 'Unexpected readiness bypass';
  exception when others then if sqlerrm<>'cloud_assisted_not_ready' then raise;end if;end;
  update public.storage_assets set deleted_at=null where camera_id=v_camera;
  -- Request regressed but IDs unchanged: do not start while operator retries.
  update public.cloud_assisted_requests set state='validando' where id=(r->>'id')::uuid;
  begin
   if v_n=1 then perform public.start_monitoria_trial(v_org);else perform public.start_sales_monitoria_trial(v_org);end if;
   raise exception 'Unexpected request-state bypass';
  exception when others then if sqlerrm<>'cloud_assisted_not_ready' then raise;end if;end;
  update public.cloud_assisted_requests set state='pronto' where id=(r->>'id')::uuid;
  -- Explicit authenticated customer confirmation uses the REAL existing RPC.
  if v_n=1 then result:=public.start_monitoria_trial(v_org);else result:=public.start_sales_monitoria_trial(v_org);end if;
  if result->>'success'<>'true' or result->>'duplicate'<>'false' then raise exception 'Start failed: %',result;end if;
  select capture_started_at into v_started from public.trial_runs where id=v_trial;
  if not exists(select 1 from public.trial_runs where id=v_trial and status='running' and capture_ends_at-v_started=case when v_n=1 then interval '24 hours' else interval '60 minutes' end) then raise exception 'Wrong duration';end if;
  if not exists(select 1 from public.cameras where id=v_camera and analysis_plan_code=case when v_n=1 then 'standard' else 'intensive' end) then raise exception 'Wrong participant plan';end if;
  if v_n=1 then result:=public.start_monitoria_trial(v_org);else result:=public.start_sales_monitoria_trial(v_org);end if;
  if result->>'duplicate'<>'true' or (select capture_started_at from public.trial_runs where id=v_trial) is distinct from v_started then raise exception 'Replay restarted clock';end if;
  begin update public.cameras set analysis_plan_code='unauthorized' where id=v_camera;raise exception 'Plan bypass';exception when others then if sqlerrm<>'cloud_assisted_trial_plan_not_authorized' then raise;end if;end;
  begin update public.cameras set name='Unauthorized rename' where id=v_camera;raise exception 'Mutation bypass';exception when others then if sqlerrm<>'cloud_assisted_identity_immutable' then raise;end if;end;
  begin update public.cameras set organization_id=v_org,site_id=v_site where id=v_camera;raise exception 'Identity bypass';exception when others then if sqlerrm<>'cloud_assisted_identity_immutable' then raise;end if;end;
  -- Conversion/status updates preserve the same camera/installation during outage.
  perform set_config('test.role','service_role',false);
  update public.agents set status='offline' where id=v_agent;
  update public.trial_runs set status='converted' where id=v_trial;
  if not exists(select 1 from public.cloud_assisted_requests where id=(r->>'id')::uuid and camera_id=v_camera and agent_id=v_agent) then raise exception 'Conversion lost binding';end if;
 end loop;
end $$;
`;
export const cloudMfaCases = `
set "test.role"='authenticated';set "test.user"='00000000-0000-4000-8000-000000000001';
set "test.aal"='aal1';set "test.require_mfa"='false';set role authenticated;
do $$begin if (select count(*) from public.cloud_assisted_requests)<>1 then raise exception 'Owner scope';end if;end$$;
-- Policy changes without a refreshed token/session: same uid and AAL1.
set "test.require_mfa"='true';
do $$begin if exists(select 1 from public.cloud_assisted_requests) then raise exception 'MFA RLS bypass';end if;end$$;
set "test.aal"='aal2';
do $$begin if (select count(*) from public.cloud_assisted_requests)<>1 then raise exception 'AAL2 recovery';end if;end$$;
set "test.user"='00000000-0000-4000-8000-000000000004';
do $$begin
 if (select count(*) from public.cloud_assisted_requests)<>1 then raise exception 'Viewer cannot observe';end if;
 begin perform public.start_monitoria_trial('00000000-0000-4000-8000-000000000010');raise exception 'Viewer start bypass';exception when others then if sqlerrm<>'not_authorized' then raise;end if;end;
 begin perform public.request_cloud_assisted_onboarding('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000100','cloud_assisted','rtsp',gen_random_uuid());raise exception 'Viewer RPC bypass';exception when insufficient_privilege then null;end;
end$$;
set "test.user"='00000000-0000-4000-8000-000000000002';
do $$begin if exists(select 1 from public.cloud_assisted_requests where organization_id<>'00000000-0000-4000-8000-000000000020') then raise exception 'Cross-organization read';end if;end$$;
set "test.user"='00000000-0000-4000-8000-000000000003';
do $$begin if exists(select 1 from public.cloud_assisted_requests) then raise exception 'Nonmember read';end if;end$$;
reset role;set "test.role"='service_role';set "test.require_mfa"='false';
`;
/** Same local workload with ALL cloud guards disabled/enabled: exact row snapshots.
 * Runs only on the disposable fixture, rolling back every synthetic local row. */
export const cloudLocalCases = `
do $$declare v_pass integer;v_trigger record;v_snapshot jsonb;v_baseline jsonb;
begin
 perform set_config('test.role','authenticated',false);perform set_config('test.user','00000000-0000-4000-8000-000000000001',false);
 for v_pass in 1..2 loop
  for v_trigger in select * from (values
   ('agents','cloud_assisted_agent_identity'),('sites','cloud_assisted_site_identity'),
   ('cameras','cloud_assisted_camera_identity'),('agent_cameras','cloud_assisted_mapping_scope'),
   ('agent_pairing_codes','cloud_assisted_pairing_scope'),('discovery_runs','cloud_assisted_no_local_discovery'),
   ('trial_runs','cloud_assisted_trial_identity'),('trial_run_cameras','cloud_assisted_trial_camera_identity')
  ) x(tab,trg) loop
   execute format('alter table public.%I %s trigger %I',v_trigger.tab,case when v_pass=1 then 'disable' else 'enable' end,v_trigger.trg);
  end loop;
  begin
   insert into public.sites values('00000000-0000-4000-8000-000000009001','00000000-0000-4000-8000-000000000010','Synthetic LOCAL');
   update public.sites set name='Local unchanged' where id='00000000-0000-4000-8000-000000009001';
   insert into public.agents(id,organization_id,site_id,name,status) values('00000000-0000-4000-8000-000000009002','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000009001','Local Agent','online');
   insert into public.cameras(id,organization_id,site_id,name,status,pairing_status) values('00000000-0000-4000-8000-000000009003','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000009001','Local camera','online','paired');
   insert into public.agent_cameras values('00000000-0000-4000-8000-000000009002','00000000-0000-4000-8000-000000009003',true,now());
   update public.agents set last_heartbeat_at=now(),metadata='{"local":true}' where id='00000000-0000-4000-8000-000000009002';
   update public.cameras set analysis_plan_code='intensive',name='Normal local edit' where id='00000000-0000-4000-8000-000000009003';
   insert into public.agent_pairing_codes(id,organization_id,site_id,code_hash) values('00000000-0000-4000-8000-000000009004','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000009001','local-test-only');
   insert into public.discovery_runs(id,organization_id,site_id,agent_id,status) values('00000000-0000-4000-8000-000000009005','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000009001','00000000-0000-4000-8000-000000009002','pending');
   insert into public.trial_runs(id,organization_id,camera_id,agent_id,status) values('00000000-0000-4000-8000-000000009006','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000009003','00000000-0000-4000-8000-000000009002','draft');
   update public.trial_runs set status='running' where id='00000000-0000-4000-8000-000000009006';
   insert into public.trial_run_cameras(id,trial_run_id,organization_id,camera_id,agent_id,status) values('00000000-0000-4000-8000-000000009007','00000000-0000-4000-8000-000000009006','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000009003','00000000-0000-4000-8000-000000009002','running');
   select jsonb_build_object('camera',(select to_jsonb(c) from public.cameras c where id='00000000-0000-4000-8000-000000009003'),'agent',(select to_jsonb(a) from public.agents a where id='00000000-0000-4000-8000-000000009002'),'trial',(select to_jsonb(t) from public.trial_runs t where id='00000000-0000-4000-8000-000000009006'),'discovery',(select to_jsonb(d) from public.discovery_runs d where id='00000000-0000-4000-8000-000000009005')) into v_snapshot;
   delete from public.trial_run_cameras where id='00000000-0000-4000-8000-000000009007';
   delete from public.trial_runs where id='00000000-0000-4000-8000-000000009006';
   delete from public.agent_cameras where agent_id='00000000-0000-4000-8000-000000009002';
   delete from public.cameras where id='00000000-0000-4000-8000-000000009003';
   delete from public.agents where id='00000000-0000-4000-8000-000000009002';
   raise exception 'ROLLBACK_LOCAL_FIXTURE';
  exception when others then if sqlerrm<>'ROLLBACK_LOCAL_FIXTURE' then raise;end if;end;
  if v_pass=1 then v_baseline:=v_snapshot;elsif v_snapshot is distinct from v_baseline then raise exception 'Local behavior changed by cloud guards';end if;
 end loop;
end$$;
`;
