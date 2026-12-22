-- Read-only commissioning gate. Supply tenant, reference camera and start of real traffic.
with params(org,ref,since) as (values ('f7f8a517-9101-48c6-a352-f1c9144c2d15'::uuid,'ae08e44e-537d-43bd-bf12-650744401047'::uuid,'2026-12-19 21:23Z'::timestamptz)),
units as (
 select m.agent_id,b.*,m.enabled and not m.paused active,
 c.monitoring_schedule=ref.monitoring_schedule schedule_ok,p.id profile,
 private.pdv_module_policy(a.metadata,m.id,c.id) policy,m.organization_id org,x.since
 from params x join public.agent_pdv_modules m on m.organization_id=x.org and m.provider='syndata'
 join public.agent_pdv_terminals b on b.module_id=m.id
 join public.cameras c on c.id=b.camera_id and c.organization_id=x.org
 join public.cameras ref on ref.id=x.ref and ref.organization_id=x.org
 left join public.camera_profiles p on p.camera_id=c.id and p.is_active
 left join public.billing_accounts a on a.organization_id=x.org
), checks as (
 select u.camera_id,u.terminal_id,u.active,u.schedule_ok,
 (select count(*)=1 from jsonb_array_elements(u.policy->'pdvAttendedContexts') ac where ac->>'terminalId'=u.terminal_id and ac->>'zoneId'=u.zone_id::text and ac->>'profileId'=u.profile::text and ac->>'moduleId'=u.module_id::text and ac->>'cameraId'=u.camera_id::text) attended,
 (select bool_and(coalesce(u.policy->k->>'enabled'='true',false)) from unnest(array['pdvAdaptiveVideoSampling','pdvCountingProfile','pdvLegacyContextualReview','pdvMediaGeometry','pdvLegacyMultipartReview']) k) policies,
 stats.* from units u cross join lateral (
 select count(*) filter(where c.analysis_state='analyzed') analyzed,
 count(*) filter(where r.state in ('done','inconclusive')) reviewed,
 count(*) filter(where r.state='failed') failures,
 count(*) filter(where exists(select from public.pdv_decision_runs d where d.clip_id=c.id and d.flow='counter')) decisions,
 count(*) filter(where exists(select from public.audit_logs l where l.organization_id=u.org and l.action='pdv_legacy_contextual_result_v1' and l.entity_id=jsonb_build_array(u.module_id,u.terminal_id,c.sale_id)::text and l.created_at>=u.since)) contextual
 from public.pdv_sale_clips c left join public.pdv_counter_review_runs r on r.clip_id=c.id and not r.is_test
 where c.organization_id=u.org and c.local_module_id=u.module_id and c.agent_id=u.agent_id and c.camera_id=u.camera_id and c.terminal_id=u.terminal_id and c.zone_id=u.zone_id and c.requested_start_at>=u.since
 ) stats
)
select *,case when active and schedule_ok and attended and policies and analyzed>0 and reviewed>0 and contextual>0 and decisions>0 and failures=0 then 'EVIDENCIAS_PRESENTES' else 'PENDENTE' end as status from checks;