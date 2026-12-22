-- Restrict the window to the deployment of the outcome counters.
select route,station,status,outcome,sum(n) requests,sum(incoming) declared_bytes,
 sum(headers) estimated_headers, sum(n) filter(where band<0) unknown_lengths
from private.origin_meter_5a
where route in (7,8) and station is not null
group by 1,2,3,4 order by 6 desc;
