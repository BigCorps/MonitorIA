-- Contato de retorno para solicitações de conexão assistida, sem expor telefone na tabela pública de pedidos.
create table private.cloud_assisted_contacts (
  request_id uuid primary key references public.cloud_assisted_requests(id) on delete cascade,
  whatsapp_e164 text not null check (whatsapp_e164 ~ '^\+55[1-9][0-9][2-9][0-9]{7,8}$'),
  consent_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table private.cloud_assisted_contacts enable row level security;
revoke all on private.cloud_assisted_contacts from public, anon, authenticated;
grant select, insert, update on private.cloud_assisted_contacts to service_role;

-- Somente backend de serviço pode gravar; membro autenticado deve ser owner/admin da organização do pedido.
create function public.save_cloud_assisted_whatsapp(
  p_request_id uuid, p_actor_id uuid, p_whatsapp_e164 text
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  if not exists (
    select 1
    from public.cloud_assisted_requests r
    join public.organization_members m on m.organization_id = r.organization_id
    where r.id = p_request_id
      and m.user_id = p_actor_id
      and m.role in ('owner','admin')
  ) then
    raise exception 'not_authorized';
  end if;
  if p_whatsapp_e164 is null or p_whatsapp_e164 !~ '^\+55[1-9][0-9][2-9][0-9]{7,8}$' then
    raise exception 'invalid_contact';
  end if;
  insert into private.cloud_assisted_contacts(request_id,whatsapp_e164)
    values(p_request_id,p_whatsapp_e164)
  on conflict (request_id) do update
    set whatsapp_e164=excluded.whatsapp_e164, consent_at=now(), updated_at=now();
  return true;
end $$;
revoke all on function public.save_cloud_assisted_whatsapp(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.save_cloud_assisted_whatsapp(uuid,uuid,text) to service_role;

-- Consulta de contatos pela Central já protegida por login, MFA e allowlist.
-- A rota pública de acompanhamento retorna apenas o booleano contactProvided.
create function public.list_cloud_assisted_whatsapps(p_request_ids uuid[])
returns table(request_id uuid, whatsapp_e164 text)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_monitoria_service_role();
  if p_request_ids is null or cardinality(p_request_ids) > 100 then
    raise exception 'invalid_request';
  end if;
  return query
    select c.request_id, c.whatsapp_e164
    from private.cloud_assisted_contacts c
    where c.request_id=any(p_request_ids);
end $$;
revoke all on function public.list_cloud_assisted_whatsapps(uuid[]) from public, anon, authenticated;
grant execute on function public.list_cloud_assisted_whatsapps(uuid[]) to service_role;