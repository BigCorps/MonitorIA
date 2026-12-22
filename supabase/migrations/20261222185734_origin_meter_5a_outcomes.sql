alter table private.origin_meter_5a
 add column station text check(station ~ '^[0-9a-f]{20}$'),
 add column outcome smallint not null default 0 check(outcome between 0 and 15);
CREATE OR REPLACE FUNCTION public.flush_origin_meter_5a(rows_in jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if now() >= '2026-12-23 20:00Z' or jsonb_array_length(rows_in) not between 1 and 256 then return; end if;
 insert into private.origin_meter_5a(bucket,route,status,band,n,incoming,headers,outgoing_headers,sampled,sampled_bytes,elapsed_ms,idle,station,outcome)
 select to_timestamp(b*300.0),r,s,k,n,i,h,o,a,y,d,e,t,coalesce(v,0)
 from jsonb_to_recordset(rows_in) as x(b bigint,r smallint,s smallint,k smallint,n int,i bigint,h bigint,o bigint,a int,y bigint,d bigint,e int,t text,v smallint);
end $function$
;
revoke all on function public.flush_origin_meter_5a(jsonb) from public,anon,authenticated;
grant execute on function public.flush_origin_meter_5a(jsonb) to service_role;
