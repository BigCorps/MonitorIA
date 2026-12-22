-- MonitorIA. Somente leitura. Dias completos no fuso de Usage, fim exclusivo.
-- Ajustar as datas abaixo. Em períodos parciais usar o mesmo horário de corte.
with windows as (
 select d, d::timestamp at time zone 'America/Los_Angeles' as lo,
 (d+1)::timestamp at time zone 'America/Los_Angeles' as hi
 from (values(date '2026-12-21'),(date '2026-12-23')) days(d)
), payloads as (
 select w.d, 'evento' kind, coalesce(a.platform,'desconhecido') platform,
 count(distinct e.camera_id) cameras,count(distinct e.id) records,count(*) frames,
 sum(f.byte_size) bytes,sum(4*ceil(f.byte_size/3.0)) base64_bytes
 from windows w join public.event_ingestion_frames f on f.created_at>=w.lo and f.created_at<w.hi
 join public.event_ingestions e on e.id=f.ingestion_id
 left join public.agents a on a.id=e.source_agent_id and a.organization_id=e.organization_id
 group by 1,2,3
 union all
 select w.d,'temporal','todos',count(distinct r.quota_camera_id),count(distinct r.session_id),count(*),
 sum((j->>'byteSize')::bigint),sum(4*ceil((j->>'byteSize')::numeric/3))
 from windows w join public.pdv_temporal_upload_reservations r on r.created_at>=w.lo and r.created_at<w.hi
 cross join lateral jsonb_array_elements(r.frames) j group by 1
 union all
 select w.d,'direto confirmado ainda registrado','todos',count(distinct g.camera_id),count(distinct g.id),count(*),
 sum((j->>'byteSize')::bigint),null::numeric
 from windows w join public.event_direct_upload_grants g on g.created_at>=w.lo and g.created_at<w.hi
 cross join lateral jsonb_array_elements(g.manifest->'frames') j where g.acknowledged_at is not null group by 1
)
select w.d as pacific_day, now()>=w.hi as day_closed,kind,platform,cameras,records,frames,
 round(bytes/1e6,2) as mb, round(base64_bytes/1e6,2) as mb_if_base64
from windows w left join payloads p using(d) order by 1,3,4;
