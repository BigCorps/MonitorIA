-- No quota bypass is enabled by this migration. Opt-in exclusively via
-- a separate authenticated, organization-scoped administrative action.
-- Keep idempotency, consent, paid-channel authorization, provider accounting,
-- evidence, freshness and cooldown unchanged. Never change global defaults.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';
CREATE TABLE private.aviso_internal_unmetered_orgs (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  justification text NOT NULL CHECK (length(trim(justification)) BETWEEN 8 AND 300),
  approved_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.aviso_internal_unmetered_orgs FROM PUBLIC, anon, authenticated;
CREATE FUNCTION private.aviso_is_internal_unmetered(p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $fn$
  SELECT EXISTS(SELECT 1 FROM private.aviso_internal_unmetered_orgs
  WHERE organization_id=p_org AND enabled=true);
$fn$;
REVOKE ALL ON FUNCTION private.aviso_is_internal_unmetered(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.aviso_is_internal_unmetered(uuid) TO service_role;

DO $patch$
DECLARE definition text;
BEGIN
  definition:=pg_get_functiondef('public.aviso_enqueue(uuid,uuid,uuid)'::regprocedure);
  IF position('private.aviso_is_internal_unmetered' in definition)>0 THEN RAISE EXCEPTION 'already_patched'; END IF;
  IF position('if r.channel<>''push'' and ct>=r.daily_limit' in definition)=0
    OR position('select count(*) into ct from public.aviso_dispatches where channel<>''push'' and (private.aviso_budget_time' in definition)=0
    OR position('if r.channel<>''push'' and ct>=coalesce(' in definition)=0
    OR position('if ct>=lim.daily_paid_message_cap' in definition)=0
    OR position('if ct>=lim.monthly_credit_cap' in definition)=0
    OR position('if ct>=r.monthly_credit_limit' in definition)=0 THEN
    RAISE EXCEPTION 'enqueue_source_drift';
  END IF;
  definition:=replace(definition,'if r.channel<>''push'' and ct>=r.daily_limit',
    'if r.channel<>''push'' and not private.aviso_is_internal_unmetered(r.organization_id) and ct>=r.daily_limit');
  -- Internal pilot dispatches do not eat into the global cap of others.
  definition:=replace(definition,
    'select count(*) into ct from public.aviso_dispatches where channel<>''push'' and (private.aviso_budget_time',
    'select count(*) into ct from public.aviso_dispatches where channel<>''push'' and not private.aviso_is_internal_unmetered(organization_id) and (private.aviso_budget_time');
  definition:=replace(definition,
    'if r.channel<>''push'' and ct>=coalesce(',
    'if r.channel<>''push'' and not private.aviso_is_internal_unmetered(r.organization_id) and ct>=coalesce(');
  definition:=replace(definition,'if ct>=lim.daily_paid_message_cap',
    'if not private.aviso_is_internal_unmetered(r.organization_id) and ct>=lim.daily_paid_message_cap');
  definition:=replace(definition,'if ct>=lim.monthly_credit_cap',
    'if not private.aviso_is_internal_unmetered(r.organization_id) and ct>=lim.monthly_credit_cap');
  definition:=replace(definition,'if ct>=r.monthly_credit_limit',
    'if not private.aviso_is_internal_unmetered(r.organization_id) and ct>=r.monthly_credit_limit');
  EXECUTE definition;

  definition:=pg_get_functiondef('private.aviso_budget_valid(uuid)'::regprocedure);
  IF position('select * into r from public.aviso_rules where id=d.rule_id;' in definition)=0 THEN
    RAISE EXCEPTION 'budget_valid_source_drift'; END IF;
  definition:=replace(definition,'select * into r from public.aviso_rules where id=d.rule_id;',
    'select * into r from public.aviso_rules where id=d.rule_id;'||
    E'\n if private.aviso_is_internal_unmetered(d.organization_id) then return true; end if;');
  EXECUTE definition;

  definition:=pg_get_functiondef('private.aviso_pilot_dispatch_guard()'::regprocedure);
  IF position('IF NEW.channel=''push'' THEN RETURN NEW; END IF;' in definition)=0 THEN
    RAISE EXCEPTION 'pilot_guard_source_drift'; END IF;
  definition:=replace(definition,'IF NEW.channel=''push'' THEN RETURN NEW; END IF;',
    'IF NEW.channel=''push'' OR private.aviso_is_internal_unmetered(NEW.organization_id) THEN RETURN NEW; END IF;');
  EXECUTE definition;
END $patch$;
COMMIT;