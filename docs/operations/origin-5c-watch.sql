-- Diagnostic only. Complete UTC buckets. No blocking or agent identifiers in external reports.
with station_hour as (
 select date_trunc('hour',bucket) as utc_hour, station, route,
 sum(n) as calls, sum(incoming) as body_bytes,
 sum(case when outcome=2 then incoming else 0 end) as duplicate_bytes,
 sum(case when status>=400 then incoming else 0 end) as refused_bytes,
 sum(case when outcome in (8,9) then incoming else 0 end) as local_or_adaptive_bytes
 from private.origin_meter_5a
 where station is not null and route in (7,8)
 group by 1,2,3
)
select *,body_bytes>=1000000000 or (refused_bytes+duplicate_bytes>=50000000 and calls>=10) as investigate
from station_hour order by utc_hour desc,body_bytes desc;
