-- Apply the concurrent indexes in docs/operations/continuity-aviso-indexes.sql
-- first on a live database. They are performance aids, not semantics.
-- The original volatile clock, eligibility and delivery checks remain authoritative.
-- Session mismatch implies the existence of the event itself in this snapshot.
-- Keep the original status comparison even after pruning synchronized sessions.
do $patch$
declare
  item record;
  src text;
begin
  for item in select * from (values
    ('private.aviso_materialize_pdv_item_differences(integer)', $old$AND c.analysis_saved_at BETWEEN clock_timestamp()$old$, $new$AND c.analysis_saved_at >= statement_timestamp()-interval '15 minutes'
   AND c.analysis_saved_at BETWEEN clock_timestamp()$new$),
    ('private.aviso_materialize_probable_children(integer)', $old$AND e.created_at BETWEEN clock_timestamp()$old$, $new$AND e.created_at >= statement_timestamp()-interval '15 minutes'
   AND e.created_at BETWEEN clock_timestamp()$new$),
    ('public.aviso_scan(integer)', $old$and a.last_observed_at>=greatest$old$, $new$and a.last_observed_at>=statement_timestamp()-interval '15 minutes'
  and a.last_observed_at>=greatest$new$),
    ('public.process_operational_session_v1(uuid)', $old$and event_row.session_status is distinct from session_row.status;$old$, $new$and (session_row.status <> 'closed_by_inactivity' or exists (
      select 1 from public.events pending
      where pending.operational_session_id=session_row.id
        and pending.session_status is distinct from 'closed_by_inactivity'
    ))
    and event_row.session_status is distinct from session_row.status;$new$)
  ) as patches(signature,needle,replacement) loop
    src := pg_get_functiondef(item.signature::regprocedure);
    if cardinality(string_to_array(src,item.needle)) <> 2 or strpos(src,item.replacement)>0 then
      raise exception 'Review current definition of %',item.signature;
    end if;
    execute replace(src,item.needle,item.replacement);
  end loop;
end
$patch$;
