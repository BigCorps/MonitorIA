create table public.pdv_timeline_revisions (
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 revision bigint not null default 1
);
alter table public.pdv_timeline_revisions enable row level security;
revoke all on public.pdv_timeline_revisions from public, anon, authenticated;
grant select on public.pdv_timeline_revisions to authenticated;
create policy pdv_timeline_revisions_select_member on public.pdv_timeline_revisions for select to authenticated
 using (organization_id = any ((select private.assistant_accessible_orgs_v3())::uuid[]));
create policy monitoria_require_mfa on public.pdv_timeline_revisions as restrictive for select to authenticated
 using ((select public.current_session_meets_mfa_policy()));
create function private.pdv_timeline_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_org uuid;
begin
 if TG_TABLE_NAME = 'agent_pdv_receipts' then
   if TG_OP = 'UPDATE' then
     if new.receipt is not distinct from old.receipt and new.sale_received_at is not distinct from old.sale_received_at then return null; end if;
   end if;
   select organization_id into v_org from public.agent_pdv_modules where id = new.module_id;
 elsif TG_TABLE_NAME = 'pdv_sale_clips' then
   if new.local_module_id is null then return null; end if;
   if TG_OP = 'UPDATE' then
     if (new.status,new.analysis_state,new.analysis_saved_at,new.content_sha256,new.preview_sha256,new.visual_submitted,new.error_code)
       is not distinct from (old.status,old.analysis_state,old.analysis_saved_at,old.content_sha256,old.preview_sha256,old.visual_submitted,old.error_code) then return null; end if;
   end if;
   v_org := new.organization_id;
 elsif TG_TABLE_NAME = 'agent_pdv_modules' then
   if (new.sales_visible_from,new.enabled,new.paused) is not distinct from (old.sales_visible_from,old.enabled,old.paused) then return null; end if;
   v_org := new.organization_id;
 end if;
 if v_org is not null then
   insert into public.pdv_timeline_revisions(organization_id) values(v_org)
     on conflict (organization_id) do update set revision = public.pdv_timeline_revisions.revision + 1;
 end if;
 return null;
end; $$;
revoke all on function private.pdv_timeline_notify() from public, anon, authenticated;
create trigger pdv_timeline_receipts_changed after insert or update of receipt,sale_received_at on public.agent_pdv_receipts
 for each row execute function private.pdv_timeline_notify();
create trigger pdv_timeline_clips_changed after insert or update of status,analysis_state,analysis_saved_at,content_sha256,preview_sha256,visual_submitted,error_code on public.pdv_sale_clips
 for each row execute function private.pdv_timeline_notify();
create trigger pdv_timeline_module_changed after update of sales_visible_from,enabled,paused on public.agent_pdv_modules
 for each row execute function private.pdv_timeline_notify();
alter publication supabase_realtime add table public.pdv_timeline_revisions;;
