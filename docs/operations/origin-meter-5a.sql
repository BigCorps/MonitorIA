-- Read only. Restrict bucket to the same UTC interval for comparisons.
with routes(route,label) as (values (0,'GET /api/agent/v2/clips/pending'),
(1,'POST /api/internal/inference-ordinary'),
(2,'GET /api/agent/v103/operational-config'),
(3,'GET /api/agent/config'),
(4,'GET /api/agent/pdv/sale-clips/pending'),
(5,'GET /api/agent/inference-profile'),
(6,'POST /api/agent/heartbeat'),
(7,'POST /api/agent/pdv/sequences'),
(8,'POST /api/agent/v2/cameras/[cameraId]/events'),
(9,'POST /api/agent/cameras/[cameraId]/events'),
(10,'POST /api/agent/cameras/[cameraId]/snapshot'),
(11,'POST /api/agent/cameras/[cameraId]/session'),
(12,'POST /api/agent/pdv/sale-clips/[requestId]/complete'),
(13,'POST /api/agent/v2/cameras/[cameraId]/events/direct/prepare')),
bands as (select route,band,sum(n) hits from private.origin_meter_5a where band>=0 group by 1,2),
ranked as (select *,sum(hits) over(partition by route order by band) cumul,sum(hits) over(partition by route) total from bands),
pct as (select route,min(case when band=0 then 0 else power(2,band-1) end) filter(where cumul>=total*.95) p95_upper from ranked group by 1)
select label,min(bucket) first_bucket,max(bucket) last_bucket,sum(n) calls,sum(idle) idle,
 sum(n) filter(where status>=400) errors, sum(n) filter(where band<0) unknown_length,
 sum(incoming) body_bytes,sum(headers) header_estimate,sum(outgoing_headers) response_header_estimate,
 round(sum(incoming)/nullif(sum(n) filter(where band>=0),0),1) avg_body,p95_upper,
 sum(sampled) response_samples,round(sum(sampled_bytes)/nullif(sum(sampled),0),1) avg_sample_response,
 round(sum(elapsed_ms)/sum(n),1) avg_ms
from private.origin_meter_5a join routes using(route) left join pct using(route)
group by label,p95_upper order by sum(incoming+headers) desc;
