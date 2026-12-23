-- No writes to customer data. Check current and historical statuses including NULL,
-- a sibling already synchronized, and exact boundaries during long-running scans.
do $test$
declare mismatches integer;
begin
  with states(s) as (values ('open'),('closed_by_inactivity'),('uncertain'),('completed'),(null::text)),
  sessions as (select row_number() over () id, s as status from states),
  events as (select id as operational_session_id, s as session_status from sessions cross join states),
  compared as (
    select (ss.status <> 'open' and e.session_status is distinct from ss.status) original,
      (ss.status <> 'open' and (ss.status <> 'closed_by_inactivity' or exists (
        select 1 from events pending where pending.operational_session_id=ss.id
          and pending.session_status is distinct from 'closed_by_inactivity'))
        and e.session_status is distinct from ss.status) candidate
    from events e join sessions ss on ss.id=e.operational_session_id
  )
  select count(*) into mismatches from compared where (original is true) <> (candidate is true);
  if mismatches <> 0 then raise exception 'session selection changed'; end if;

  with times as (
    select now() as started, now()+delay as checked, now()+delta as observed
    from unnest(array[interval '0 sec',interval '2 sec',interval '20 min']) delay
    cross join unnest(array[interval '-16 min',interval '-15 min',interval '-14 min',interval '0 sec',interval '1 min',interval '5 min',null::interval]) delta
  )
  select count(*) into mismatches from times
  where observed between checked-interval '15 minutes' and checked+interval '1 minute'
    and not (observed >= started-interval '15 minutes');
  if mismatches <> 0 then raise exception 'valid notice lost'; end if;
end
$test$;
select true as verified;
