-- RTSP P2 stays off until VM provisioning daemon is upgraded and flagged on.
-- The database persists AES-GCM ciphertext only, never camera URL or password.
alter table private.cloud_provisioner_jobs
drop constraint cloud_provisioner_jobs_operation_check,
add constraint cloud_provisioner_jobs_operation_check check
(operation in ('provision_rtmp_link','provision_rtsp_pull','verify','start','stop','reveal_link'));
alter table private.cloud_provisioner_jobs
drop constraint cloud_provisioner_jobs_check1,
add constraint cloud_provisioner_jobs_check1 check
((operation in ('provision_rtmp_link','provision_rtsp_pull'))=(expected_revision is not null));

CREATE OR REPLACE FUNCTION public.enqueue_cloud_provisioner_job(p_job_id uuid, p_request_id uuid, p_actor_id uuid, p_vm_id text, p_operation text, p_expected_revision integer, p_envelope jsonb, p_signature text, p_expires_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if p_operation in ('provision_rtmp_link','provision_rtsp_pull') then
    if r.mode <> 'cloud_assisted' or
       (p_operation='provision_rtmp_link' and coalesce(r.resolved_protocol,r.protocol)<>'rtmp') or
       (p_operation='provision_rtsp_pull' and coalesce(r.resolved_protocol,r.protocol)<>'rtsp')
      then raise exception 'protocol_unsupported'; end if;
    if p_operation='provision_rtsp_pull' and coalesce(p_envelope->'args'->'sealedSource'->>'v','')<>'1'
      then raise exception 'invalid_request'; end if;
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
end $function$;
CREATE OR REPLACE FUNCTION public.claim_cloud_provisioner_job(p_vm_id text, p_nonce text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    where vm_id = p_vm_id and state = 'queued' and operation in ('provision_rtmp_link','provision_rtsp_pull') and expires_at <= now() + interval '2 minutes';
  select * into j from private.cloud_provisioner_jobs
    where vm_id = p_vm_id and state = 'queued' order by created_at limit 1 for update skip locked;
  if not found then return jsonb_build_object('job', null); end if;
  update private.cloud_provisioner_jobs set state = 'claimed', claimed_at = now(), lease_expires_at = now() + interval '20 minutes'
    where id = j.id;
  return jsonb_build_object('job', jsonb_build_object('id', j.id, 'requestId', j.request_id, 'operation', j.operation,
    'expectedRevision', j.expected_revision, 'createdBy', j.created_by, 'installationId', j.installation_id,
    'envelope', j.envelope, 'signature', j.signature));
end $function$;
