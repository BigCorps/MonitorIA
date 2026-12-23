-- The equality already excludes NULL. Make it explicit so a hashed subplan
-- can still use events_session_nonidle_idx after decorrelation on large cameras.
do $patch$
declare
  src text := pg_get_functiondef('public.process_operational_session_v1(uuid)'::regprocedure);
  needle constant text := 'where pending.operational_session_id=session_row.id';
  replacement constant text := 'where pending.operational_session_id=session_row.id
        and pending.operational_session_id is not null';
begin
  if cardinality(string_to_array(src,needle)) <> 2 or strpos(src,replacement)>0 then
    raise exception 'Review the session lookup before applying';
  end if;
  execute replace(src,needle,replacement);
end
$patch$;
