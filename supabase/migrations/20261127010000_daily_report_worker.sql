-- Daily report worker: service-only RPCs, bounded claims, no paid channels.
begin;
alter table public.daily_report_runs add column claim_token uuid, add column claimed_at timestamptz, add column ready boolean not null default false;
alter table public.daily_report_runs add column has_activity boolean not null default false;
create or replace function public.daily_report_fiscal_coverage(p_org uuid,p_branches text[],p_from timestamptz,p_to timestamptz)
returns boolean language sql stable security invoker set search_path='' as $$
 select cardinality(p_branches) between 1 and 50 and p_from<p_to and p_to-p_from<=interval '26 hours'
 and not exists(select 1 from unnest(p_branches) b(branch) where not exists(
  select 1 from public.pdv_legal_sync_checkpoints cp where cp.organization_id=p_org and cp.branch_code=b.branch and cp.status='enabled' and cp.last_successful_at>=p_to
 ) or not coalesce((select range_agg(tstzrange(s.window_from,s.window_to,'[)')) @> tstzrange(p_from,p_to,'[)')
 from public.pdv_legal_sync_batches s where s.organization_id=p_org and s.branch_code=b.branch and s.state='committed' and s.window_to>p_from and s.window_from<p_to),false));
$$;
-- A day is materialized independently of push consent/preferences. Refresh
-- every six hours until the next day; delivery primary key survives refresh.
create or replace function public.daily_report_claim_run()
returns jsonb language plpgsql security definer set search_path='' as $$
declare c record; r public.daily_report_runs; token uuid:=gen_random_uuid();
begin
 perform private.require_monitoria_service_role();
 delete from public.daily_report_runs where id in(select expired.id from public.daily_report_runs expired where expired.expires_at<=now() or not exists(select 1 from public.camera_entitlements e where e.organization_id=expired.organization_id and e.assistant_access_allowed) limit 100);
 select o.id,o.name,s.timezone,(now() at time zone s.timezone)::date-1 as day
 into c from public.organizations o
 cross join lateral(select s.timezone from public.sites s where s.organization_id=o.id order by s.created_at,s.id limit 1)s
 where exists(select 1 from pg_timezone_names tz where tz.name=s.timezone)
 and exists(select 1 from public.organization_members m where m.organization_id=o.id)
 and exists(select 1 from public.camera_entitlements e where e.organization_id=o.id and e.assistant_access_allowed and e.metadata_retention_days>0)
 and not exists(select 1 from public.daily_report_runs d where d.organization_id=o.id and d.reference_date=(now() at time zone s.timezone)::date-1
 and (d.ready and d.updated_at>now()-interval '6 hours' or d.claimed_at>now()-interval '5 minutes'))
 order by o.id limit 1;
 if not found then return null; end if;
 insert into public.daily_report_runs(organization_id,reference_date,timezone,completeness,expires_at,claim_token,claimed_at)
 values(c.id,c.day,c.timezone,'partial',now()+interval '1 day',token,now())
 on conflict(organization_id,reference_date) do update set claim_token=token,claimed_at=now()
 where (public.daily_report_runs.claimed_at is null or public.daily_report_runs.claimed_at<=now()-interval '5 minutes')
 and (not public.daily_report_runs.ready or public.daily_report_runs.updated_at<=now()-interval '6 hours')
 returning * into r;
 if not found then return null;end if;
 return jsonb_build_object('id',r.id,'token',token,'organizationId',c.id,'name',c.name,'date',c.day,'timezone',c.timezone);
end $$;
create or replace function public.daily_report_finish_run(p_id uuid,p_token uuid,p_snapshot jsonb,p_modules text[],p_activity boolean,p_complete boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare r public.daily_report_runs;
begin
 perform private.require_monitoria_service_role();
 if jsonb_typeof(p_snapshot)<>'object' or octet_length(p_snapshot::text)>250000 or cardinality(p_modules)>2 then return false;end if;
 update public.daily_report_runs set snapshot=p_snapshot,modules=p_modules,has_activity=p_activity,completeness=case when p_complete then 'complete' else 'partial' end,
 ready=true,updated_at=now(),claim_token=null,claimed_at=null,expires_at=now()+interval '2 days'
 where id=p_id and claim_token=p_token and claimed_at>now()-interval '5 minutes'
 and exists(select 1 from public.camera_entitlements e where e.organization_id=daily_report_runs.organization_id and e.assistant_access_allowed)
 returning * into r;
 if not found then return false;end if;
 insert into public.daily_report_receipts(report_id,organization_id,user_id)
 select r.id,r.organization_id,m.user_id from public.organization_members m where m.organization_id=r.organization_id
 on conflict do nothing;
 return true;
end $$;
-- Exact current enrollment, session, consent, MFA, tenant, origin, entitlement.
create or replace function private.daily_report_push_bindings(p_org uuid,p_user uuid)
returns table(app_id uuid,origin text,subscription_id uuid,external_alias text)
language sql stable security definer set search_path='' as $$
 select distinct b.app_id,b.origin,b.subscription_id,b.external_alias from public.aviso_push_bindings b
 join public.organization_members m on m.organization_id=b.organization_id and m.user_id=b.user_id
 join private.aviso_push_devices d on d.origin=b.origin and d.device_id=b.device_id
 join auth.sessions s on s.id=d.session_id and s.user_id=d.user_id
 where b.organization_id=p_org and b.user_id=p_user and b.origin=private.aviso_expected_push_origin(p_org)
 and b.revoked_at is null and b.expires_at>now()
 and d.revoked_at is null and d.expires_at>now() and d.user_id=b.user_id and d.organization_id=b.organization_id and d.generation=b.generation
 and (s.not_after is null or s.not_after>now()) and (not private.user_effective_mfa_required(s.user_id) or s.aal='aal2')
 and exists(select 1 from public.camera_entitlements e where e.organization_id=p_org and e.assistant_access_allowed)
 -- Report push has its own opt-in and production feature flag. Retain the
 -- global provider kill switch and exact enrollment, but do not restrict
 -- entitled users to the historic Avisos pilot allowlist.
 and exists(select 1 from private.aviso_runtime v where v.singleton and v.delivery_enabled);
$$;
create or replace function public.daily_report_claim_delivery(p_test_user uuid default null,p_test_org uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare job record; delivery public.daily_report_deliveries; token uuid:=gen_random_uuid(); bindings jsonb;
begin
 perform private.require_monitoria_service_role();
 -- An interrupted sending operation remains unknown; never auto-resend.
 update public.daily_report_deliveries set state='unknown',updated_at=now() where state='sending' and claimed_at<now()-interval '5 minutes';
 select q.report_id,q.organization_id,q.user_id,r.reference_date,r.modules,private.aviso_expected_push_origin(q.organization_id) origin into job
 from public.daily_report_receipts q join public.daily_report_runs r on r.id=q.report_id and r.organization_id=q.organization_id
 left join public.daily_report_preferences p on p.organization_id=q.organization_id and p.user_id=q.user_id
 where ((p_test_user is null and p_test_org is null) or (p_test_user=q.user_id and p_test_org=q.organization_id)) and r.ready and r.expires_at>now() and r.reference_date=(now() at time zone r.timezone)::date-1
 and (now() at time zone r.timezone)::time>=coalesce(p.send_at,'08:00'::time)
 and coalesce(p.enabled,true) and (coalesce(p.include_empty_days,true) or r.has_activity)
 and not exists(select 1 from public.daily_report_deliveries d where d.report_id=q.report_id and d.user_id=q.user_id)
 and exists(select 1 from private.daily_report_push_bindings(q.organization_id,q.user_id))
 order by r.reference_date,q.report_id,q.user_id limit 1;
 if not found then return null;end if;
 select jsonb_agg(to_jsonb(b)) into bindings from (select * from private.daily_report_push_bindings(job.organization_id,job.user_id) limit 21)b;
 if bindings is null or jsonb_array_length(bindings)>20 then return null;end if;
 insert into public.daily_report_deliveries(report_id,organization_id,user_id,origin,state,claim_token,claimed_at,attempts)
 values(job.report_id,job.organization_id,job.user_id,job.origin,'sending',token,now(),1)
 on conflict do nothing returning * into delivery;
 if not found then return null;end if;
 return jsonb_build_object('reportId',delivery.report_id,'userId',delivery.user_id,'organizationId',delivery.organization_id,'token',token,'idempotencyKey',delivery.idempotency_key,'date',job.reference_date,'pdv','pdv'=any(job.modules),'origin',delivery.origin,'bindings',bindings);
end $$;
create or replace function public.daily_report_confirm_delivery(p_report uuid,p_user uuid,p_token uuid,p_subscriptions uuid[])
returns boolean language plpgsql security definer set search_path='' as $$
declare d public.daily_report_deliveries;
begin
 perform private.require_monitoria_service_role();
 select * into d from public.daily_report_deliveries where report_id=p_report and user_id=p_user and claim_token=p_token and state='sending' and claimed_at>now()-interval '1 minute' for update;
 if not found or cardinality(p_subscriptions) not between 1 and 20 then return false;end if;
 if not exists(select 1 from public.daily_report_runs r left join public.daily_report_preferences p on p.organization_id=d.organization_id and p.user_id=p_user where r.id=p_report and r.organization_id=d.organization_id and r.ready and r.expires_at>now() and r.reference_date=(now() at time zone r.timezone)::date-1 and coalesce(p.enabled,true) and (coalesce(p.include_empty_days,true) or r.has_activity) and (now() at time zone r.timezone)::time>=coalesce(p.send_at,'08:00'::time)) or
 (select count(distinct b.subscription_id) from private.daily_report_push_bindings(d.organization_id,p_user)b where b.origin=d.origin and b.subscription_id=any(p_subscriptions))<>cardinality(p_subscriptions) then return false;end if;
 update public.daily_report_deliveries set subscription_ids=p_subscriptions,updated_at=now() where report_id=p_report and user_id=p_user and claim_token=p_token;
 return true;
end $$;
create or replace function public.daily_report_finish_delivery(p_report uuid,p_user uuid,p_token uuid,p_state text,p_provider uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform private.require_monitoria_service_role();
 if p_state not in ('accepted','rejected','unknown','cancelled') or (p_state='accepted' and p_provider is null) then return false;end if;
 update public.daily_report_deliveries set state=p_state,provider_message_id=p_provider,updated_at=now()
 where report_id=p_report and user_id=p_user and claim_token=p_token and state='sending';
 return found;
end $$;
revoke all on function private.daily_report_push_bindings(uuid,uuid) from public,anon,authenticated;
revoke all on function public.daily_report_fiscal_coverage(uuid,text[],timestamptz,timestamptz),public.daily_report_claim_run(),public.daily_report_finish_run(uuid,uuid,jsonb,text[],boolean,boolean),public.daily_report_claim_delivery(uuid,uuid),public.daily_report_confirm_delivery(uuid,uuid,uuid,uuid[]),public.daily_report_finish_delivery(uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.daily_report_fiscal_coverage(uuid,text[],timestamptz,timestamptz),public.daily_report_claim_run(),public.daily_report_finish_run(uuid,uuid,jsonb,text[],boolean,boolean),public.daily_report_claim_delivery(uuid,uuid),public.daily_report_confirm_delivery(uuid,uuid,uuid,uuid[]),public.daily_report_finish_delivery(uuid,uuid,uuid,text,uuid) to service_role;
-- Service-only, read-only observations: count cameras with evidence in each
-- local clock hour. No claim of full monitoring or zero movement.
create or replace function public.daily_report_observation_hours(p_org uuid,p_camera_ids uuid[],p_from timestamptz,p_to timestamptz,p_timezone text)
returns table(hour integer,camera_count bigint)
language sql stable security invoker set search_path='' as $observation$
 select extract(hour from h.captured_at at time zone p_timezone)::integer,count(distinct h.camera_id)
 from public.camera_health_observations h
 join public.camera_entitlements e on e.organization_id=h.organization_id and e.camera_id=h.camera_id
 where h.organization_id=p_org and h.camera_id=any(p_camera_ids)
 and cardinality(p_camera_ids) between 1 and 500
 and p_from<p_to and p_to-p_from<=interval '26 hours'
 and h.captured_at>=p_from and h.captured_at<p_to
 and e.assistant_access_allowed and e.metadata_retention_days>0
 and h.captured_at>=now()-e.metadata_retention_days*interval '1 day'
 and (e.access_source<>'trial' or exists(select 1 from public.trial_runs tr
  where tr.id=e.trial_run_id and tr.organization_id=p_org and tr.exploration_ends_at>now()
  and h.captured_at>=tr.capture_started_at and h.captured_at<tr.capture_ends_at))
 group by 1 order by 1
$observation$;
revoke all on function public.daily_report_observation_hours(uuid,uuid[],timestamptz,timestamptz,text) from public,anon,authenticated;
grant execute on function public.daily_report_observation_hours(uuid,uuid[],timestamptz,timestamptz,text) to service_role;
-- Metadata-only history, never raw snapshot or other recipients' deliveries.
create or replace function public.daily_report_history(p_org uuid)
returns table(reference_date date,updated_at timestamptz,completeness text)
language sql stable security definer set search_path='' as $$
 select r.reference_date,r.updated_at,r.completeness from public.daily_report_runs r
 join public.daily_report_receipts q on q.report_id=r.id and q.organization_id=r.organization_id
 where r.organization_id=p_org and q.user_id=(select auth.uid())
 and private.is_org_member(p_org) and (select public.current_session_meets_mfa_policy())
 and r.ready and r.expires_at>now()
 and exists(select 1 from public.camera_entitlements e where e.organization_id=p_org and e.assistant_access_allowed and e.metadata_retention_days>0)
 order by r.reference_date desc limit 31;
$$;
revoke all on function public.daily_report_history(uuid) from public,anon;
grant execute on function public.daily_report_history(uuid) to authenticated;
commit;
