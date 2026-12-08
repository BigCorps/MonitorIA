-- Validated local receipt evidence schema; keep legacy PDV Legal registrations intact.
-- Keep the existing PDV Legal receipt FK semantics, and add an exact local
-- module receipt/terminal binding instead of writing synthetic fiscal rows.
begin;
set local lock_timeout='2s';
set local statement_timeout='15s';
alter table public.agent_pdv_modules add constraint agent_pdv_modules_clip_scope_unique unique(id,organization_id,agent_id,branch_code);
alter table public.agent_pdv_receipts add constraint agent_pdv_receipts_clip_scope_unique unique(module_id,sale_id,terminal_id);
alter table public.agent_pdv_terminals add constraint agent_pdv_terminals_clip_scope_unique unique(module_id,terminal_id,camera_id,zone_id);
alter table public.pdv_sale_clips add column local_module_id uuid;
alter table public.pdv_sale_clips add column legacy_organization_id uuid generated always as
 (case when local_module_id is null then organization_id else null end) stored;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_legacy_receipt_fkey foreign key(legacy_organization_id,branch_code,terminal_id,sale_id)
 references public.pdv_legal_sale_records(organization_id,branch_code,terminal_id,sale_id) on delete cascade;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_local_module_fkey foreign key(local_module_id,organization_id,agent_id,branch_code)
 references public.agent_pdv_modules(id,organization_id,agent_id,branch_code) on delete cascade;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_local_receipt_fkey foreign key(local_module_id,sale_id,terminal_id)
 references public.agent_pdv_receipts(module_id,sale_id,terminal_id) on delete cascade;
alter table public.pdv_sale_clips add constraint pdv_sale_clips_local_binding_fkey foreign key(local_module_id,terminal_id,camera_id,zone_id)
 references public.agent_pdv_terminals(module_id,terminal_id,camera_id,zone_id) on delete cascade;
-- This initial pilot preserves the existing legacy unique key and conflict
-- target. A collision across modules is rejected, never reassigns evidence.
-- Before supporting multiple local modules with duplicate branch/register/
-- sale IDs in one tenant, migrate the unique key and all writers together.
alter table public.pdv_sale_clips drop constraint pdv_sale_clips_organization_id_branch_code_terminal_id_sal_fkey;
CREATE OR REPLACE FUNCTION public.pdv_temporal_register(p_org uuid, p_session uuid, p_camera uuid, p_digest text, p_sequence jsonb, p_frames jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare existing text;
begin
 if p_org is null or p_session is null or p_camera is null or p_digest is null or p_digest !~ '^[a-f0-9]{64}$'
 or jsonb_typeof(p_sequence) is distinct from 'object' or jsonb_typeof(p_frames) is distinct from 'array' then return false;end if;
 if p_sequence->>'organizationId' is distinct from p_org::text or p_sequence->>'sessionId' is distinct from p_session::text or p_sequence->>'cameraId' is distinct from p_camera::text or jsonb_array_length(p_frames) not between 2 and 64 then return false;end if;
 if exists(select 1 from jsonb_object_keys(p_sequence) k where k not in ('version','organizationId','cameraId','sessionId','zoneId','branchId','terminalId','startedAt','endedAt','clock','coverage','frames','localReceipt')) then return false;end if;
 if jsonb_typeof(p_sequence->'frames') is distinct from 'array' or jsonb_array_length(p_sequence->'frames')<>jsonb_array_length(p_frames) then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_frames) f where jsonb_typeof(f)<>'object' or f->>'sha256' is null or f->>'sha256' !~ '^[a-f0-9]{64}$'
 or f->>'evidenceId' is null or f->>'storagePath' is distinct from p_org::text||'/'||p_session::text||'/'||(f->>'evidenceId')||'/'||(f->>'sha256')||'.jpg') then return false;end if;
 if exists(select 1 from jsonb_array_elements(p_frames) with ordinality f(v,n) join jsonb_array_elements(p_sequence->'frames') with ordinality r(v,n) using(n) where f.v->>'evidenceId' is distinct from r.v->>'evidenceId') then return false;end if;
 perform 1 from public.pdv_temporal_gates where organization_id=p_org and enabled for update;if not found then return false;end if;
 if not exists(select 1 from public.pdv_temporal_upload_reservations r where r.organization_id=p_org and r.session_id=p_session and r.digest=p_digest and r.frames=p_frames and r.created_at>clock_timestamp()-interval '24 hours' and r.byte_size=(select sum((f->>'byteSize')::bigint) from jsonb_array_elements(p_frames) f)) then return false;end if;
 if p_sequence->>'version'='2' then
  if not exists(select 1 from public.pdv_sale_clips cl
   join public.agent_pdv_modules m on m.id=cl.local_module_id
   join public.agent_pdv_receipts r on r.module_id=m.id and r.sale_id=cl.sale_id and r.terminal_id=cl.terminal_id
   join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=cl.terminal_id and t.camera_id=cl.camera_id and t.zone_id=cl.zone_id
   join public.agent_cameras ac on ac.agent_id=cl.agent_id and ac.camera_id=cl.camera_id and ac.enabled
   join public.cameras c on c.id=cl.camera_id and c.organization_id=cl.organization_id and c.site_id=m.site_id
   where cl.organization_id=p_org and cl.id=p_session and cl.camera_id=p_camera and cl.status='claimed'
    and cl.lease_expires_at>clock_timestamp() and cl.expires_at>clock_timestamp()
    and m.organization_id=p_org and m.agent_id=cl.agent_id and m.enabled and not m.paused and m.activated_at is not null
    and m.provider='syndata' and p_sequence->'localReceipt'->>'provider'=m.provider
    and p_sequence->'localReceipt'->>'moduleId'=m.id::text and p_sequence->'localReceipt'->>'saleId'=cl.sale_id
    and p_sequence->>'branchId'=cl.branch_code and p_sequence->>'terminalId'=cl.terminal_id and p_sequence->>'zoneId'=cl.zone_id::text
    and (p_sequence->>'startedAt')::timestamptz=cl.requested_start_at and (p_sequence->>'endedAt')::timestamptz=cl.requested_end_at
    and (m.sales_visible_from is null or r.sale_received_at>=m.sales_visible_from)) then return false;end if;
 elsif p_sequence->>'version'='1' and not (p_sequence ? 'localReceipt') then
 if not exists(select 1 from public.cameras c join public.pdv_legal_camera_bindings b on b.camera_id=c.id and b.organization_id=c.organization_id
  where c.id=p_camera and c.organization_id=p_org and b.status='draft' and b.branch_code=p_sequence->>'branchId' and b.terminal_id=p_sequence->>'terminalId' and b.zone_id::text=p_sequence->>'zoneId') then return false;end if;
 else return false; end if;
 select digest into existing from public.pdv_temporal_sessions where organization_id=p_org and session_id=p_session;
 if found then return existing=p_digest;end if;
 update public.pdv_temporal_sessions set state='exhausted',lease_token=null,leased_until=null,updated_at=clock_timestamp() where organization_id=p_org and state in ('pending','leased') and expires_at<=clock_timestamp();
 if (select count(*) from public.pdv_temporal_sessions where organization_id=p_org and state in ('pending','leased'))>=100 then return false;end if;
 insert into public.pdv_temporal_sessions(organization_id,session_id,camera_id,digest,sequence,frames) values(p_org,p_session,p_camera,p_digest,p_sequence,p_frames);return true;
end $function$;
revoke all on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.pdv_temporal_register(uuid,uuid,uuid,text,jsonb,jsonb) to service_role;
commit;
