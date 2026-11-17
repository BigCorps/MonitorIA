-- PENDENTE DE APROVAÇÃO: NÃO aplicar em produção sem pedido explícito do responsável.
-- Fila do provisionador de saída (P1). Não altera cobrança, trial, Agent,
-- cloud_assisted_requests nem as RPCs existentes. Sem segredos: o envelope é
-- assinado fora do banco (Vercel) e só contém identificadores e a operação.
create table private.cloud_provisioner_jobs (
  id uuid primary key,
  request_id uuid not null references public.cloud_assisted_requests(id) on delete restrict,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  installation_id uuid references private.cloud_assisted_installations(id) on delete restrict,
  vm_id text not null check (vm_id ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  operation text not null check (operation in ('provision_rtmp_link','verify','start','stop','reveal_link')),
  expected_revision integer check (expected_revision >= 0),
  envelope jsonb not null check (octet_length(envelope::text) <= 2048),
  signature text not null check (signature ~ '^[a-f0-9]{64}$'),
  state text not null default 'queued' check (state in ('queued','claimed','succeeded','failed','expired')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  finished_at timestamptz,
  error_code text check (error_code is null or error_code ~ '^[a-z0-9_]{1,64}$'),
  result jsonb not null default '{}'::jsonb check (octet_length(result::text) <= 4096),
  -- Margem para diferença de relógio entre Vercel (envelope) e banco.
  check (expires_at > created_at - interval '2 minutes' and expires_at <= created_at + interval '20 minutes'),
  check ((operation = 'provision_rtmp_link') = (expected_revision is not null))
);
create unique index cloud_provisioner_one_active_job_per_request
  on private.cloud_provisioner_jobs(request_id) where state in ('queued','claimed');
create index cloud_provisioner_vm_queue on private.cloud_provisioner_jobs(vm_id, created_at) where state = 'queued';
create index cloud_provisioner_request_history on private.cloud_provisioner_jobs(request_id, created_at desc);
create index cloud_provisioner_org on private.cloud_provisioner_jobs(organization_id);
create index cloud_provisioner_installation on private.cloud_provisioner_jobs(installation_id);
create index cloud_provisioner_actor on private.cloud_provisioner_jobs(created_by);
alter table private.cloud_provisioner_jobs enable row level security;
revoke all on private.cloud_provisioner_jobs from public, anon, authenticated;
grant all on private.cloud_provisioner_jobs to service_role;

-- Anti-replay das requisições HMAC da VM (janela de 60 s; guardamos 1 h).
create table private.cloud_provisioner_nonces (
  vm_id text not null,
  nonce text not null check (nonce ~ '^[A-Za-z0-9_-]{22,64}$'),
  seen_at timestamptz not null default now(),
  primary key (vm_id, nonce)
);
alter table private.cloud_provisioner_nonces enable row level security;
revoke all on private.cloud_provisioner_nonces from public, anon, authenticated;
grant all on private.cloud_provisioner_nonces to service_role;

create function private.consume_cloud_provisioner_nonce(p_vm_id text, p_nonce text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from private.cloud_provisioner_nonces where seen_at < now() - interval '1 hour';
  insert into private.cloud_provisioner_nonces(vm_id, nonce) values (p_vm_id, p_nonce);
exception when unique_violation then
  raise exception 'replayed_request';
end $$;
revoke all on function private.consume_cloud_provisioner_nonce(text,text) from public, anon, authenticated;

-- Chamado só após principal(true) (sessão + MFA + allowlist) na rota HTTP.
create function public.enqueue_cloud_provisioner_job(
  p_job_id uuid, p_request_id uuid, p_actor_id uuid, p_vm_id text, p_operation text,
  p_expected_revision integer, p_envelope jsonb, p_signature text, p_expires_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.cloud_assisted_requests%rowtype; i private.cloud_assisted_installations%rowtype;
begin
  perform private.require_monitoria_service_role();
  if p_actor_id is null or not exists(select 1 from auth.users where id = p_actor_id) then raise exception 'not_authorized'; end if;
  select * into r from public.cloud_assisted_requests where id = p_request_id for update;
  if not found then raise exception 'request_not_found'; end if;
  select * into i from private.cloud_assisted_installations where request_id = r.id;
  -- Jobs vencidos não podem bloquear novos pedidos enquanto a VM estiver offline.
  update private.cloud_provisioner_jobs set state = 'expired', error_code = 'job_expired', finished_at = now()
    where vm_id = p_vm_id and state = 'queued' and expires_at <= now();
  if p_envelope->>'jobId' is distinct from p_job_id::text
    or p_envelope->>'createdBy' is distinct from p_actor_id::text
    or p_envelope->'expectedRevision' is distinct from coalesce(to_jsonb(p_expected_revision), 'null'::jsonb)
    or p_envelope->>'requestId' is distinct from r.id::text
    or p_envelope->>'organizationId' is distinct from r.organization_id::text
    or p_envelope->>'vmId' is distinct from p_vm_id
    or p_envelope->>'operation' is distinct from p_operation then raise exception 'invalid_request'; end if;
  if p_operation = 'provision_rtmp_link' then
    if r.mode <> 'cloud_assisted' or coalesce(r.resolved_protocol, r.protocol) <> 'rtmp' then raise exception 'protocol_unsupported'; end if;
    if r.state not in ('diagnosticando','conectando') then raise exception 'invalid_transition'; end if;
    if p_expected_revision is distinct from r.revision then raise exception 'revision_conflict'; end if;
    if p_envelope->'installationId' is distinct from 'null'::jsonb then raise exception 'invalid_request'; end if;
  else
    if i.id is null or p_envelope->>'installationId' is distinct from i.id::text then raise exception 'invalid_request'; end if;
    if r.mode <> 'cloud_assisted' or r.state not in ('conectando','validando','pronto') then raise exception 'invalid_transition'; end if;
    if p_expected_revision is not null then raise exception 'invalid_request'; end if;
  end if;
  if (select count(*) from private.cloud_provisioner_jobs where vm_id = p_vm_id and state in ('queued','claimed')) >= 10 then
    raise exception 'provisioner_busy';
  end if;
  insert into private.cloud_provisioner_jobs(id, request_id, organization_id, installation_id, vm_id, operation,
    expected_revision, envelope, signature, created_by, expires_at)
  values (p_job_id, r.id, r.organization_id, i.id, p_vm_id, p_operation, p_expected_revision, p_envelope, p_signature, p_actor_id, p_expires_at);
  insert into public.audit_logs(organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (r.organization_id, p_actor_id, 'cloud_provisioner.enqueue', 'cloud_assisted_request', r.id::text,
      jsonb_build_object('jobId', p_job_id, 'operation', p_operation, 'vmId', p_vm_id));
  return jsonb_build_object('jobId', p_job_id, 'state', 'queued');
exception when unique_violation then
  raise exception 'job_already_active';
end $$;
revoke all on function public.enqueue_cloud_provisioner_job(uuid,uuid,uuid,text,text,integer,jsonb,text,timestamptz) from public, anon, authenticated;
grant execute on function public.enqueue_cloud_provisioner_job(uuid,uuid,uuid,text,text,integer,jsonb,text,timestamptz) to service_role;

-- Chamado só após HMAC válido da VM. Entrega no máximo um job por vez.
create function public.claim_cloud_provisioner_job(p_vm_id text, p_nonce text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j private.cloud_provisioner_jobs%rowtype;
begin
  perform private.require_monitoria_service_role();
  perform private.consume_cloud_provisioner_nonce(p_vm_id, p_nonce);
  update private.cloud_provisioner_jobs set state = 'expired', error_code = 'job_expired', finished_at = now()
    where vm_id = p_vm_id and state = 'queued' and expires_at <= now();
  update private.cloud_provisioner_jobs set state = 'expired', error_code = 'lease_expired', finished_at = now()
    where vm_id = p_vm_id and state = 'claimed' and lease_expires_at <= now();
  -- O daemon é serial (trava local): um novo claim da mesma VM prova que o job
  -- anterior não está mais em execução (resposta perdida ou reinício). Libera a fila.
  update private.cloud_provisioner_jobs set state = 'expired', error_code = 'claim_abandoned', finished_at = now()
    where vm_id = p_vm_id and state = 'claimed';
  -- Provision tem efeito no banco (prepare): só entrega com folga de validade.
  update private.cloud_provisioner_jobs set state = 'expired', error_code = 'job_expired', finished_at = now()
    where vm_id = p_vm_id and state = 'queued' and operation = 'provision_rtmp_link' and expires_at <= now() + interval '2 minutes';
  select * into j from private.cloud_provisioner_jobs
    where vm_id = p_vm_id and state = 'queued' order by created_at limit 1 for update skip locked;
  if not found then return jsonb_build_object('job', null); end if;
  update private.cloud_provisioner_jobs set state = 'claimed', claimed_at = now(), lease_expires_at = now() + interval '20 minutes'
    where id = j.id;
  return jsonb_build_object('job', jsonb_build_object('id', j.id, 'requestId', j.request_id, 'operation', j.operation,
    'expectedRevision', j.expected_revision, 'createdBy', j.created_by, 'installationId', j.installation_id,
    'envelope', j.envelope, 'signature', j.signature));
end $$;
revoke all on function public.claim_cloud_provisioner_job(text,text) from public, anon, authenticated;
grant execute on function public.claim_cloud_provisioner_job(text,text) to service_role;

-- Resultado já sanitizado por esquema estrito na rota; aqui só persistimos.
create function public.complete_cloud_provisioner_job(
  p_vm_id text, p_nonce text, p_job_id uuid, p_ok boolean, p_error_code text, p_result jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare j private.cloud_provisioner_jobs%rowtype;
begin
  perform private.require_monitoria_service_role();
  if p_nonce is not null then perform private.consume_cloud_provisioner_nonce(p_vm_id, p_nonce); end if;
  select * into j from private.cloud_provisioner_jobs where id = p_job_id and vm_id = p_vm_id for update;
  if not found or j.state <> 'claimed' or j.lease_expires_at <= now() then raise exception 'job_not_claimed'; end if;
  if p_ok is null or (p_ok and p_error_code is not null) or (not p_ok and p_error_code is null) then raise exception 'invalid_request'; end if;
  update private.cloud_provisioner_jobs set state = case when p_ok then 'succeeded' else 'failed' end,
    error_code = p_error_code, result = coalesce(p_result, '{}'::jsonb), finished_at = now() where id = j.id;
  insert into public.audit_logs(organization_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (j.organization_id, null, 'cloud_provisioner.complete', 'cloud_assisted_request', j.request_id::text,
      jsonb_build_object('jobId', j.id, 'operation', j.operation, 'ok', p_ok, 'errorCode', p_error_code));
  return jsonb_build_object('jobId', j.id, 'state', case when p_ok then 'succeeded' else 'failed' end);
end $$;
revoke all on function public.complete_cloud_provisioner_job(text,text,uuid,boolean,text,jsonb) from public, anon, authenticated;
grant execute on function public.complete_cloud_provisioner_job(text,text,uuid,boolean,text,jsonb) to service_role;

-- Leitura para a Central (via service_role depois de principal(true)); sem envelope/assinatura.
create function public.list_cloud_provisioner_jobs(p_request_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x order by x->>'createdAt' desc), '[]'::jsonb) from (
    select jsonb_build_object('id', id, 'operation', operation, 'state', state, 'errorCode', error_code,
      'result', result, 'createdAt', created_at, 'finishedAt', finished_at) as x
    from private.cloud_provisioner_jobs where request_id = p_request_id order by created_at desc limit 10) q
$$;
revoke all on function public.list_cloud_provisioner_jobs(uuid) from public, anon, authenticated;
grant execute on function public.list_cloud_provisioner_jobs(uuid) to service_role;

-- Identificador da instalação para assinar envelopes de verify/start/stop/reveal.
create function public.cloud_assisted_installation_for_request(p_request_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from private.cloud_assisted_installations where request_id = p_request_id
$$;
revoke all on function public.cloud_assisted_installation_for_request(uuid) from public, anon, authenticated;
grant execute on function public.cloud_assisted_installation_for_request(uuid) to service_role;

-- Candidato ao vínculo (somente leitura). O Agent 1.0.6 pode responder
-- connectedCameraIds=[] mesmo com connected=1; o UUID real da câmera é obtido
-- AQUI, com as MESMAS condições que a ação 'bind' exige: mesma organização,
-- site dedicado da instalação, Agent Linux que consumiu o código de pareamento
-- desta instalação e câmera pareada habilitada para esse Agent. Só devolve IDs
-- quando há exatamente uma câmera; nunca adivinha.
create function public.cloud_assisted_binding_candidate(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.cloud_assisted_requests%rowtype; i private.cloud_assisted_installations%rowtype;
  v_agent uuid; v_cameras uuid[];
begin
  perform private.require_monitoria_service_role();
  select * into r from public.cloud_assisted_requests where id = p_request_id;
  if not found then raise exception 'request_not_found'; end if;
  select * into i from private.cloud_assisted_installations where request_id = r.id;
  if i.id is null or i.pairing_id is null then return jsonb_build_object('status', 'not_prepared'); end if;
  select a.id into v_agent
    from public.agent_pairing_codes p
    join public.agents a on a.id = p.used_by_agent_id
   where p.id = i.pairing_id and p.used_at is not null
     and a.organization_id = r.organization_id and a.site_id = i.site_id
     and a.status <> 'disabled' and a.platform = 'linux';
  if v_agent is null then return jsonb_build_object('status', 'agent_not_paired'); end if;
  if i.agent_id is not null and i.agent_id <> v_agent then return jsonb_build_object('status', 'agent_mismatch'); end if;
  select array_agg(c.id order by c.id) into v_cameras
    from public.cameras c
    join public.agent_cameras ac on ac.camera_id = c.id
   where c.organization_id = r.organization_id and c.site_id = i.site_id
     and c.pairing_status = 'paired' and ac.agent_id = v_agent and ac.enabled;
  if coalesce(cardinality(v_cameras), 0) = 0 then
    return jsonb_build_object('status', 'camera_not_registered', 'agentId', v_agent);
  end if;
  if cardinality(v_cameras) > 1 then
    return jsonb_build_object('status', 'ambiguous_cameras', 'agentId', v_agent, 'cameraCount', cardinality(v_cameras));
  end if;
  return jsonb_build_object('status', 'ready', 'agentId', v_agent, 'cameraId', v_cameras[1], 'installationId', i.id);
end $$;
revoke all on function public.cloud_assisted_binding_candidate(uuid) from public, anon, authenticated;
grant execute on function public.cloud_assisted_binding_candidate(uuid) to service_role;
