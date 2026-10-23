-- Atribuição dos leads VIP ao projeto e à organização real; nunca por semelhança de e-mail.
-- Criado separado da base principal para não reescrever histórico de migrations.
create or replace function private.marketing_link_vip_lead_to_project()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
 v_organization_id uuid;
begin
 if new.project_id is null then return new; end if;
 select organization_id into v_organization_id from public.vip_projects where id = new.project_id;
 if v_organization_id is null then return new; end if;
 insert into public.marketing_commercial_links(
   lead_source, lead_id, organization_id, link_method,
   source_attribution
 )
 values('vip_landing',new.id,v_organization_id,'verified_manual',
    jsonb_build_object('project_id',new.project_id,'interest',new.commercial_interest,
                       'acquisition',new.acquisition))
 on conflict (lead_source,lead_id) do nothing;
 return new;
end;
$$;
revoke all on function private.marketing_link_vip_lead_to_project() from public, anon, authenticated;
drop trigger if exists trg_marketing_link_vip_lead on public.vip_lead_requests;
create trigger trg_marketing_link_vip_lead
  after insert or update of project_id on public.vip_lead_requests
  for each row execute function private.marketing_link_vip_lead_to_project();

create or replace function private.marketing_link_vip_organization()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
 if new.organization_id is null then return new; end if;
 insert into public.marketing_commercial_links(
   lead_source,lead_id,organization_id,link_method,source_attribution
 )
 select 'vip_landing', l.id, new.organization_id, 'verified_manual',
   jsonb_build_object('project_id',new.id,'interest',l.commercial_interest,
                      'acquisition',l.acquisition)
 from public.vip_lead_requests l
 where l.project_id = new.id
 on conflict (lead_source,lead_id) do nothing;
 return new;
end;
$$;
revoke all on function private.marketing_link_vip_organization() from public, anon, authenticated;
drop trigger if exists trg_marketing_link_vip_org on public.vip_projects;
create trigger trg_marketing_link_vip_org
  after insert or update of organization_id on public.vip_projects
  for each row execute function private.marketing_link_vip_organization();
