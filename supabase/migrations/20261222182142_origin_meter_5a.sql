-- Service-only aggregate sink. No raw requests, labels, URLs, tokens or identities.
create table private.origin_meter_5a(
 received timestamptz not null default clock_timestamp(), bucket timestamptz not null,
 route smallint not null check(route between 0 and 13), status smallint not null,
 band smallint not null, n int not null check(n between 1 and 256),
 incoming bigint not null, headers bigint not null, outgoing_headers bigint not null,
 sampled int not null, sampled_bytes bigint not null, elapsed_ms bigint not null, idle int not null
);
alter table private.origin_meter_5a enable row level security;
revoke all on private.origin_meter_5a from public,anon,authenticated,service_role;
create function public.flush_origin_meter_5a(rows_in jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
 if now() >= '2026-12-23 20:00Z' or jsonb_array_length(rows_in) not between 1 and 256 then return; end if;
 insert into private.origin_meter_5a(bucket,route,status,band,n,incoming,headers,outgoing_headers,sampled,sampled_bytes,elapsed_ms,idle)
 select to_timestamp(b*300.0),r,s,k,n,i,h,o,a,y,d,e
 from jsonb_to_recordset(rows_in) as x(b bigint,r smallint,s smallint,k smallint,n int,i bigint,h bigint,o bigint,a int,y bigint,d bigint,e int);
end $$;
revoke all on function public.flush_origin_meter_5a(jsonb) from public,anon,authenticated;
grant execute on function public.flush_origin_meter_5a(jsonb) to service_role;
