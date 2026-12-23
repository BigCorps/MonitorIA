-- Preserve claims, receipt ordering, replay windows and grants. No cross-request cache.
-- Patch only known fragments so other safeguards in the live definitions survive.
do $patch$
declare
  src text := pg_get_functiondef('public.pdv_legacy_multipart_source_v1(uuid,uuid,text,text)'::regprocedure);
  ctx text := pg_get_functiondef('public.claim_legacy_pdv_contextual_review_v1(uuid,uuid,uuid,text)'::regprocedure);
  policy_call constant text := 'private.pdv_module_policy(b.metadata,p_module,t.camera_id)';
  account_join constant text := 'join public.billing_accounts b on b.organization_id=p_org';
  recovery_join constant text := 'select 1 from public.pdv_sale_clips recovered join public.audit_logs recovery';
begin
  if cardinality(string_to_array(src,policy_call)) <> 19
     or cardinality(string_to_array(src,account_join)) <> 2
     or cardinality(string_to_array(ctx,recovery_join)) <> 2
     or position('syndata_u2_review_recovery_20261222' in ctx) = 0 then
    raise exception 'Unexpected PDV function definition. Review the queue migration before applying.';
  end if;

  -- OFFSET 0 prevents flattening the lateral projection into 18 evaluations.
  src := replace(replace(src,policy_call,'mp.policy'),account_join,$sql$join public.billing_accounts b on b.organization_id=p_org
 -- Read the scoped policy once per matching account and terminal in this statement.
 cross join lateral (select private.pdv_module_policy(b.metadata,p_module,t.camera_id) as policy offset 0) mp$sql$);
  -- Restrict the audit scan once. The original join still validates each clip.
  ctx := replace(ctx,recovery_join,$sql$with recovery_log as materialized (
 select organization_id,entity_id,entity_type,action,actor_user_id from public.audit_logs
 where organization_id=p_org and entity_type='pdv_sale_clip' and action='syndata_u2_review_recovery_20261222' and actor_user_id is null
 )
 select 1 from public.pdv_sale_clips recovered join recovery_log recovery$sql$);
  execute src;
  execute ctx;
end
$patch$;
