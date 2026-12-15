-- Matching paid Qwen counts already have a final dashboard result. Do not send them to Luna.
create or replace function public.pdv_overdue_single_candidates_v1(p_org uuid,p_agent uuid,p_camera uuid)
returns table(clip_id uuid)
language sql stable set search_path='' as $$
 select c.id from public.pdv_sale_clips c
 join public.pdv_local_inference_workers w on w.organization_id=c.organization_id and w.agent_id=c.agent_id and w.camera_id=c.camera_id
 left join public.pdv_local_inference_results r on r.clip_id=c.id
 where c.organization_id=p_org and c.agent_id=p_agent and c.camera_id=p_camera
 and w.enabled and w.v4_enabled and w.luna_enabled and w.luna_review_percent=100
 and c.status='ready' and not c.visual_submitted and c.local_module_id is null and c.part_count=1
 and c.ready_at>=w.v4_started_at and c.ready_at<=now()-interval '30 minutes' and c.expires_at>now()
 and (r.clip_id is null or (r.organization_id=p_org and r.agent_id=p_agent and r.engine_revision='hybrid-v4'
 and r.status in ('candidate','inconclusive') and r.video_sha256=c.content_sha256
 and (r.report#>>'{reviewRouting,needsComplement}'='true' or (r.status='inconclusive' and r.report is null and r.lease_until<=now()))))
 and not exists(select 1 from public.pdv_local_luna_reviews l where l.clip_id=c.id and l.engine_revision='hybrid-v4')
 and not exists(select 1 from public.pdv_legal_sale_records s where s.organization_id=c.organization_id and s.branch_code=c.branch_code and s.terminal_id=c.terminal_id and s.sale_id=c.sale_id
 and s.has_payment_record and not s.is_reversed and s.cancelled_units=0 and s.registered_units between 1 and 100
 and r.report#>>'{tracks,status}'='candidate' and r.report#>'{tracks,candidateCount}'=to_jsonb(s.registered_units))
 order by c.ready_at,c.id limit 24
$$;
revoke all on function public.pdv_overdue_single_candidates_v1(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.pdv_overdue_single_candidates_v1(uuid,uuid,uuid) to service_role;