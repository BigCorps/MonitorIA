-- Independent private OAuth resource. No grants to either MCP or any Storage role.
begin;
create table public.video_audit_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null,
  registration_hash text not null check (length(registration_hash)=64),
  cameras jsonb not null check (jsonb_typeof(cameras)='array' and jsonb_array_length(cameras)>0),
  challenge text not null,
  code_hash text unique,
  token_hash text unique,
  created_at timestamptz not null default now(),
  code_until timestamptz not null default now() + interval '90 seconds',
  expires_at timestamptz not null default now() + interval '1 hour',
  revoked_at timestamptz,
  check (num_nonnulls(code_hash,token_hash)=1)
);
create index video_audit_owner on public.video_audit_sessions(user_id,client_id) where revoked_at is null;
alter table public.video_audit_sessions enable row level security;
revoke all on public.video_audit_sessions from public,anon,authenticated,monitoria_mcp_readonly,service_role;
grant select,insert,update on public.video_audit_sessions to service_role;

-- The server supplies a digest, never an OAuth bearer or a caller-selected Storage path.
create function public.video_audit_scope_v1(p_digest text)
returns table (user_id uuid, client_id text, registration_hash text, organization_id uuid,
               site_id uuid,camera_id uuid, valid_until timestamptz, plan text)
language sql stable security invoker set search_path='' as $$
 select g.user_id,g.client_id,g.registration_hash,c.organization_id,c.site_id,c.id,
        least(g.expires_at,r.capture_ends_at,case when r.access_source='grace_period'
          then r.grace_ends_at else r.period_ends_at end),r.plan_code::text
 from public.video_audit_sessions g
 cross join lateral jsonb_to_recordset(g.cameras) k(org uuid,site uuid,camera uuid)
 join public.organization_members m on m.organization_id=k.org and m.user_id=g.user_id
   and m.role in ('owner','admin') and m.created_at<=g.created_at
 join public.sites s on s.id=k.site and s.organization_id=k.org
 join public.cameras c on c.id=k.camera and c.site_id=s.id and c.organization_id=k.org
 join public.camera_entitlements r on r.organization_id=c.organization_id and r.camera_id=c.id
 where c.pairing_status='paired' and g.token_hash=p_digest and g.revoked_at is null and g.expires_at>now()
   and r.monitoring_allowed and r.clip_enabled
   and (r.capture_ends_at is null or r.capture_ends_at>now())
   and (case when r.access_source='grace_period' then r.grace_ends_at else r.period_ends_at end
        is null or (case when r.access_source='grace_period' then r.grace_ends_at else r.period_ends_at end)>now())
$$;

-- Keyset pages per camera, not offsets into an expiring list. No model output or images.
create function public.video_audit_files_v1(
 p_digest text, p_org uuid, p_site uuid, p_camera uuid, p_kind text,
 p_from timestamptz, p_to timestamptz, p_after uuid, p_limit int,
 p_file uuid, p_event uuid, p_branch text, p_terminal text, p_sale text, p_fiscal boolean, p_legacy jsonb, p_local boolean, p_official boolean
) returns table (file_id uuid, bucket text, object_name text, bytes bigint, sha text,
 valid_until timestamptz, starts_at timestamptz, ends_at timestamptz, event_id uuid,
 branch_code text, terminal_id text, sale_id text, part_index int, part_count int,
 zone_id uuid, analysis_zone_id uuid, provider text, fiscal jsonb, object_version text)
language sql stable security invoker set search_path='' as $$
 with scope as materialized (
   select * from public.video_audit_scope_v1(p_digest) g
   where g.organization_id=p_org and g.site_id=p_site and g.camera_id=p_camera
 ), candidates as (
   select a.id as file_id,'event-clips'::text as bucket,a.storage_path as object_name,
     a.byte_size::bigint as bytes,a.content_sha256 as sha,least(g.valid_until,a.expires_at,e.expires_at) as valid_until,
     e.started_at as starts_at,e.ended_at as ends_at,e.id as event_id,
     null::text as branch_code,null::text as terminal_id,null::text as sale_id,
     null::int as part_index,null::int as part_count,null::uuid as zone_id,null::uuid as analysis_zone_id,
     null::text as provider,null::jsonb as fiscal
   from scope g
   join public.events e on e.organization_id=g.organization_id and e.site_id=g.site_id and e.camera_id=g.camera_id
   join public.storage_assets a on a.event_id=e.id and a.camera_id=e.camera_id and a.organization_id=e.organization_id
   where p_kind='event' and not p_fiscal and p_sale is null
     and e.deleted_at is null and e.expires_at>now() and a.deleted_at is null and a.expires_at>now()
     and a.status='ready' and a.kind='preserved_clip' and a.mime_type='video/mp4' and a.bucket='event-clips'
     and a.storage_path=concat(p_org,'/',p_camera,'/',to_char(e.started_at at time zone 'UTC','YYYY/MM/DD'),'/',e.id,'/clip.mp4')
     and (p_event is null or e.id=p_event) and (p_file is null or a.id=p_file)
     and (p_after is null or a.id>p_after)
     and (p_from is null or e.ended_at>=p_from) and (p_to is null or e.started_at<p_to)
   union all
   select p.id,'pdv-sale-clips',concat(p_org,'/',p_camera,'/',p.id,'.mp4'),p.byte_size::bigint,p.content_sha256,
     least(g.valid_until,p.expires_at),p.requested_start_at,p.requested_end_at,null::uuid,
     p.branch_code,p.terminal_id,p.sale_id,p.part_index::int,p.part_count::int,p.zone_id,p.analysis_zone_id,
     case when p.local_module_id is null then 'pdv_legal' else 'syndata' end,
     case when p_fiscal and p_file=p.id then
       case when p.local_module_id is not null then jsonb_build_object(
         'opened_at',lr.receipt->'openedAt','received_at',lr.sale_received_at,'synced_at',lr.received_at,
         'reversed_at',lr.receipt->'reversedAt','reversed',lr.receipt->'isReversed',
         'total',lr.receipt->'totalAmount','paid_record',lr.receipt->'hasPaymentRecord',
         'registered',lr.receipt->'registeredUnits','cancelled',lr.receipt->'cancelledUnits',
         'items',(select jsonb_agg(jsonb_build_object('line',i->'lineId','code',i->'productCode','name',i->'name',
           'quantity',i->'quantity','cancelled',i->'cancelledQuantity','at',i->'recordedAt','cancelled_at',i->'cancelledAt',
           'total',i->'totalAmount','unit_price',i->'unitPrice','discount',i->'discount') order by n)
           from jsonb_array_elements(lr.receipt#>'{fiscalDetails,items}') with ordinality as lines(i,n)),
         'payments',(select jsonb_agg(jsonb_build_object('method',v->'label','amount',v->'amount','change',v->'change'))
           from jsonb_array_elements(lr.receipt#>'{fiscalDetails,payments}') as payments(v)))
       else jsonb_build_object('opened_at',r.opened_at,'received_at',r.received_at,'synced_at',r.synced_at,
          'reversed_at',r.reversed_at,'reversed',r.is_reversed,'total',r.total_amount,
          'paid_record',r.has_payment_record,'registered',r.registered_units,'cancelled',r.cancelled_units,
          'cancelled_amount',r.cancelled_amount,'payments',null,
          'items',(select jsonb_agg(jsonb_build_object('line',i.line_position,'code',i.product_code,'name',i.product_name,
            'quantity',i.quantity,'is_cancelled',i.is_cancelled,'at',i.moved_at,'cancelled_at',i.cancelled_at) order by i.line_position)
            from public.pdv_legal_sale_items i where (i.organization_id,i.branch_code,i.terminal_id,i.sale_id)=
              (p.organization_id,p.branch_code,p.terminal_id,p.sale_id))) end
     end
   from scope g
   join public.pdv_sale_clips p on p.organization_id=g.organization_id and p.camera_id=g.camera_id
   join public.sites s on s.id=g.site_id and s.organization_id=g.organization_id
   left join public.pdv_customer_visibility_floors f on f.organization_id=p.organization_id
   left join public.agent_pdv_modules m on m.id=p.local_module_id and m.organization_id=p.organization_id
      and m.site_id=s.id and m.agent_id=p.agent_id and m.branch_code=p.branch_code
      and m.enabled and not m.paused and m.activated_at is not null and m.provider='syndata'
   left join public.agent_pdv_receipts lr on lr.module_id=m.id and lr.terminal_id=p.terminal_id and lr.sale_id=p.sale_id
   left join public.pdv_legal_sale_records r on p.local_module_id is null and
     (r.organization_id,r.branch_code,r.terminal_id,r.sale_id)=(p.organization_id,p.branch_code,p.terminal_id,p.sale_id)
   where p_kind='sale' and g.plan='intensive' and p_event is null and p.status='ready' and p.expires_at>now()
     and (p_file is null or p.id=p_file) and (p_after is null or p.id>p_after)
     and (p_from is null or p.requested_end_at>=p_from) and (p_to is null or p.requested_start_at<p_to)
     and (p_sale is null or (p.branch_code,p.terminal_id,p.sale_id)=(p_branch,p_terminal,p_sale))
     and (f.visible_from is null or coalesce(lr.sale_received_at,r.received_at)>=f.visible_from)
     and (
       (p_local and lr.sale_id is not null and lr.sale_received_at>=coalesce(m.sales_visible_from,m.activated_at)
        and exists(select from public.agent_pdv_terminals t where t.module_id=m.id and t.camera_id=p.camera_id
             and t.zone_id=p.zone_id and t.terminal_id=p.terminal_id)
        and exists(select from public.agent_cameras ac join public.agents ag on ag.id=ac.agent_id
             where ac.camera_id=p.camera_id and ac.agent_id=m.agent_id and ac.enabled
             and ag.organization_id=p_org and ag.site_id=p_site and ag.status<>'disabled')
        and exists(select from public.pdv_temporal_gates gt where gt.organization_id=p_org and gt.enabled))
       or
       (p_official and r.sale_id is not null and s.pdv_legal_branch_code=p.branch_code
        and (exists(select from jsonb_array_elements(p_legacy) l
                  where l->>'code'=p.branch_code and (l->'terminalIds') ? p.terminal_id)
          or exists(select from public.pdv_legal_official_branches ob where ob.organization_id=p_org
                  and ob.site_id=p_site and ob.branch_code=p.branch_code and ob.status='enabled'
                  and p.terminal_id=any(ob.terminal_ids)))
        and exists(select from public.pdv_legal_connections cn where cn.organization_id=p_org and cn.status='paused')
        and exists(select from public.pdv_legal_read_budgets b where b.organization_id=p_org and b.enabled)
        and exists(select from public.pdv_legal_sync_checkpoints cp where cp.organization_id=p_org
          and cp.branch_code=p.branch_code and cp.status='enabled')
        and exists(select from public.pdv_legal_camera_bindings b where b.organization_id=p_org
          and b.camera_id=p_camera and b.terminal_id=p.terminal_id and b.branch_code=p.branch_code
          and b.zone_id=p.zone_id and b.status='draft'))
     )
 )
 select x.*,o.version::text from candidates x
 join storage.objects o on o.bucket_id=x.bucket and o.name=x.object_name
 join storage.buckets b on b.id=o.bucket_id and b.public=false
 where o.version is not null and x.bytes>0 and x.sha ~ '^[0-9a-f]{64}$' and x.valid_until>now()
   and o.metadata->>'size'=x.bytes::text and o.metadata->>'mimetype'='video/mp4'
 order by x.file_id limit least(greatest(p_limit,1),101)
$$;
revoke all on function public.video_audit_scope_v1(text),
 public.video_audit_files_v1(text,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,int,uuid,uuid,text,text,text,boolean,jsonb,boolean,boolean)
 from public,anon,authenticated,monitoria_mcp_readonly;
grant execute on function public.video_audit_scope_v1(text),
 public.video_audit_files_v1(text,uuid,uuid,uuid,text,timestamptz,timestamptz,uuid,int,uuid,uuid,text,text,text,boolean,jsonb,boolean,boolean)
 to service_role;
-- Storage serves all bytes directly. One attempt per URL, reconciled by a
-- scoped client acknowledgement. An unacknowledged URL is NOT a download.
create table public.video_audit_transfers (
 id uuid primary key default gen_random_uuid(),
 audit_id uuid not null,
 agent text not null check (agent in ('codex','claude')),
 user_id uuid not null,
 client_id text not null,
 organization_id uuid not null,
 site_id uuid not null,
 camera_id uuid not null,
 bucket text not null check (bucket in ('event-clips','pdv-sale-clips')),
 file_id uuid not null,
 sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
 expected_bytes bigint not null check(expected_bytes>0),
 issued_at timestamptz not null default now(),
 outcome text not null default 'issued' check (outcome in ('issued','verified','failed','reused')),
 acknowledged_at timestamptz,
 reported_bytes bigint check(reported_bytes between 0 and expected_bytes),
 usd_per_gb numeric check(usd_per_gb>=0),
 estimated_egress_usd numeric generated always as
   (case when reported_bytes=0 then 0 else reported_bytes*usd_per_gb/1000000000::numeric end) stored,
 check ((outcome='issued')=(acknowledged_at is null)),
 check (outcome<>'verified' or reported_bytes is not distinct from expected_bytes),
 check (outcome<>'reused' or reported_bytes is not distinct from 0)
);
create index video_audit_run on public.video_audit_transfers
 (audit_id,client_id,user_id,organization_id,site_id,camera_id,sha256);
alter table public.video_audit_transfers enable row level security;
revoke all on public.video_audit_transfers from public,anon,authenticated,monitoria_mcp_readonly,service_role;
grant select,insert,update(outcome,acknowledged_at,reported_bytes) on public.video_audit_transfers to service_role;

-- Bind an acknowledgement to the issuing principal and live camera scope.
-- A renewed session may flush pending receipts. Identical retries do not double-count.
create function public.video_audit_ack_v1(p_digest text,p_id uuid,p_audit uuid,p_agent text,
  p_outcome text,p_bytes bigint,p_sha text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare t public.video_audit_transfers%rowtype;
begin
 select a.* into t from public.video_audit_transfers a
 join public.video_audit_scope_v1(p_digest) s on
   (s.user_id,s.client_id,s.organization_id,s.site_id,s.camera_id)=
   (a.user_id,a.client_id,a.organization_id,a.site_id,a.camera_id)
 where a.id=p_id and a.audit_id=p_audit and a.agent=p_agent for update of a;
 if not found or p_outcome is null or p_outcome not in ('verified','failed')
    or p_bytes<0 or p_bytes>t.expected_bytes
    or (p_outcome='verified' and (p_bytes is distinct from t.expected_bytes or p_sha is distinct from t.sha256))
    then return false; end if;
 if t.outcome<>'issued' then
   return t.outcome=p_outcome and t.reported_bytes is not distinct from p_bytes;
 end if;
 update public.video_audit_transfers set outcome=p_outcome,acknowledged_at=now(),reported_bytes=p_bytes
  where id=t.id;
 return true;
end $$;
revoke all on function public.video_audit_ack_v1(text,uuid,uuid,text,text,bigint,text) from public,anon,authenticated,monitoria_mcp_readonly;
grant execute on function public.video_audit_ack_v1(text,uuid,uuid,text,text,bigint,text) to service_role;
-- The caller cannot see another agent's measurements, even for the same audit UUID.
create function public.video_audit_usage_v1(p_digest text,p_audit uuid,p_agent text,p_org uuid,p_site uuid,p_camera uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 with scoped as (
   select t.*,row_number() over(partition by t.sha256 order by t.issued_at,t.id) as ordinal
   from public.video_audit_transfers t
   join public.video_audit_scope_v1(p_digest) s on
    (s.user_id,s.client_id,s.organization_id,s.site_id,s.camera_id)=
    (t.user_id,t.client_id,t.organization_id,t.site_id,t.camera_id)
   where t.audit_id=p_audit and t.agent=p_agent and t.organization_id=p_org
    and t.site_id=p_site and t.camera_id=p_camera
 )
 select jsonb_build_object('agent',p_agent,'organization_id',p_org,'site_id',p_site,'camera_id',p_camera,
   'urls_issued',count(*) filter(where outcome<>'reused'),
   'verified_downloads',count(*) filter(where outcome='verified'),
   'distinct_verified_sha256',count(distinct sha256) filter(where outcome='verified'),
   'repeated_issues',count(*) filter(where ordinal>1 and outcome<>'reused'),
   'reused',count(*) filter(where outcome='reused'),
   'failed',count(*) filter(where outcome='failed'),
   'unacknowledged',count(*) filter(where outcome='issued'),
   'unknown_bytes',count(*) filter(where reported_bytes is null),
   'measured_bytes',coalesce(sum(reported_bytes),0),
   'estimated_measured_egress_usd',case when count(*) filter(where reported_bytes>0 and usd_per_gb is null)=0
      then coalesce(sum(estimated_egress_usd),0) end)
 from scoped
$$;
revoke all on function public.video_audit_usage_v1(text,uuid,text,uuid,uuid,uuid) from public,anon,authenticated,monitoria_mcp_readonly;
grant execute on function public.video_audit_usage_v1(text,uuid,text,uuid,uuid,uuid) to service_role;
commit;
