-- Keep confirmed session, confidence, evidence, freshness, tenant and dedupe gates.
-- A partially open access barrier can visibly transition to fully closed.
do $$
declare definition text;
  target text := 't.from_state IN (''open'',''closing'') AND t.to_state=''closed''';
  replacement text := 't.from_state IN (''open'',''partially_open'',''closing'') AND t.to_state=''closed''';
begin
  select pg_get_functiondef('private.aviso_materialize_closings(integer)'::regprocedure) into definition;
  if length(definition)-length(replace(definition,target,''))<>length(target) then raise exception 'closing_bridge_definition_changed'; end if;
  execute replace(definition,target,replacement);
end $$;
