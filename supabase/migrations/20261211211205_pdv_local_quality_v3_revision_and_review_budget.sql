alter table public.pdv_local_inference_workers add column luna_review_percent smallint not null default 10 check(luna_review_percent between 0 and 100);
alter table public.pdv_local_inference_results add column hybrid_v2_report jsonb check(hybrid_v2_report is null or pg_column_size(hybrid_v2_report)<=40000);
alter table public.pdv_local_inference_results drop constraint pdv_local_inference_results_engine_revision_check,add constraint pdv_local_inference_results_engine_revision_check check(engine_revision in ('qwen-v1','hybrid-v1','hybrid-v2','hybrid-v3'));
alter table public.pdv_local_luna_reviews drop constraint pdv_local_luna_reviews_engine_revision_check,add constraint pdv_local_luna_reviews_engine_revision_check check(engine_revision in ('hybrid-v2','hybrid-v3'));
alter table public.pdv_local_luna_reviews drop constraint pdv_local_luna_reviews_pkey,add primary key(clip_id,engine_revision);
CREATE OR REPLACE FUNCTION public.reserve_pdv_local_luna(p_agent uuid, p_org uuid, p_clip uuid, p_lease uuid, p_video text, p_zone text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare allowed public.pdv_local_inference_workers%rowtype; total bigint; used bigint; permit uuid; rev text;
begin
 if current_user <> 'service_role' then raise exception 'service_role_required'; end if;
 select * into allowed from public.pdv_local_inference_workers where agent_id=p_agent and organization_id=p_org and enabled and luna_enabled for update;
 if not found then return null; end if;
 select r.engine_revision into rev from public.pdv_local_inference_results r join public.pdv_sale_clips c on c.id=r.clip_id where r.clip_id=p_clip and r.agent_id=p_agent and r.organization_id=p_org and r.lease_id=p_lease and r.video_sha256=p_video and r.zone_sha256=p_zone and r.engine_revision in ('hybrid-v2','hybrid-v3') and r.status in ('candidate','inconclusive') and r.report#>>'{reviewRouting,needsComplement}'='true' and c.status='ready' and c.expires_at>now() and c.camera_id=allowed.camera_id;
 if rev is null then return null; end if;
 select count(*) into total from public.pdv_local_inference_results where agent_id=p_agent and organization_id=p_org and status in ('candidate','inconclusive') and report is not null and engine_revision=rev;
 select count(*) into used from public.pdv_local_luna_reviews where agent_id=p_agent and organization_id=p_org and engine_revision=rev;
 if used>=floor(total*allowed.luna_review_percent/100.0) then return null; end if;
 insert into public.pdv_local_luna_reviews(clip_id,agent_id,organization_id,video_sha256,zone_sha256,engine_revision,status) values(p_clip,p_agent,p_org,p_video,p_zone,rev,'reserved') on conflict(clip_id,engine_revision) do nothing returning permit_id into permit;
 return permit;
end; $function$
;
