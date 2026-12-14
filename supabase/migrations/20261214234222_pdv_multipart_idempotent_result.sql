-- Idempotent result persistence after an acknowledged multipart reservation.
create or replace function public.finish_legacy_pdv_multipart_v1(p_org uuid,p_permit text,p_metadata jsonb)
returns boolean language plpgsql set search_path='' as $$
declare permit_row public.audit_logs%rowtype;
begin
 if p_permit is null or p_permit !~ '^[0-9]{1,18}$' or jsonb_typeof(p_metadata) is distinct from 'object' or p_metadata->>'permit' is distinct from p_permit or octet_length(p_metadata::text)>524288 then return false;end if;
 perform pg_advisory_xact_lock(hashtextextended('pdv-multipart-result:'||p_permit,0));
 select * into permit_row from public.audit_logs a where a.id=p_permit::bigint and a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_type='pdv_sale' and a.actor_user_id is null;
 if not found or permit_row.metadata->'revision' is distinct from p_metadata->'revision' or permit_row.metadata->'clips' is distinct from p_metadata->'clips' then return false;end if;
 if exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_result_v1' and a.entity_id=permit_row.entity_id and a.metadata->>'permit'=p_permit and a.actor_user_id is null) then return true;end if;
 if exists(select 1 from public.audit_logs a where a.organization_id=p_org and a.action='pdv_legacy_multipart_claim_v1' and a.entity_id=permit_row.entity_id and a.id>permit_row.id and a.metadata->'revision'=permit_row.metadata->'revision' and a.metadata->'clips'=permit_row.metadata->'clips') then return false;end if;
 insert into public.audit_logs(organization_id,actor_user_id,action,entity_type,entity_id,metadata) values(p_org,null,'pdv_legacy_multipart_result_v1','pdv_sale',permit_row.entity_id,p_metadata);
 return true;
end $$;
revoke all on function public.finish_legacy_pdv_multipart_v1(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.finish_legacy_pdv_multipart_v1(uuid,text,jsonb) to service_role;
