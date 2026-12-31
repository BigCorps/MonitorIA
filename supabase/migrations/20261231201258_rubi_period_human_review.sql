-- Independent, human-only review. No capture, receipt, event or model mutation.
-- The UI uses the already-authorized Rubi daily scope. Only its server endpoint
-- can call this RPC. A browser cannot supply the org, actor or binding.
set local lock_timeout = '2s';

create table private.rubi_period_human_reviews (
 session_id uuid not null references public.operational_sessions(id) on delete cascade,
 version integer not null check (version>0),
 organization_id uuid not null,
 module_id uuid not null references public.agent_pdv_modules(id) on delete cascade,
 local_date date not null,
 source_revision text not null check (source_revision ~ '^[0-9a-f]{64}$'),
 -- Delete the dependent review with the first expiring source event as well.
 retention_event uuid not null references public.events(id) on delete cascade,
 actor_ref text not null check (actor_ref ~ '^[0-9a-f]{64}$'),
 decision text not null check (decision in ('checked','recheck','unclear','reopened')),
 visual_units integer check (visual_units is null or (visual_units between 0 and 9999 and decision in ('checked','recheck'))),
 recorded_at timestamptz not null default clock_timestamp(),
 expires_at timestamptz not null check (expires_at>recorded_at),
 primary key (session_id,module_id,version)
);
create index rubi_period_review_event on private.rubi_period_human_reviews(retention_event);
create index rubi_period_review_expiry on private.rubi_period_human_reviews(module_id,expires_at);
alter table private.rubi_period_human_reviews enable row level security;
revoke all on private.rubi_period_human_reviews from public,anon,authenticated,service_role;
grant select,insert,delete on private.rubi_period_human_reviews to service_role;

create function public.rubi_period_human_review_v1(
 p_org uuid,p_site uuid,p_general uuid,p_checkout uuid,p_module uuid,p_terminal text,p_profile uuid,
 p_actor uuid,p_session uuid,p_day date,p_start timestamptz,p_end timestamptz,p_scope text,
 p_expected text,p_version integer,p_decision text,p_units integer
) returns jsonb
language plpgsql security invoker set search_path='' set timezone='UTC' set lock_timeout='1500ms'
as $review$
declare
 s public.operational_sessions%rowtype;
 prev private.rubi_period_human_reviews%rowtype;
 save boolean:=p_decision is not null;
 total integer; visible integer; anchor uuid; expiry timestamptz;
 facts text; evidence text; revision text; reviewer text; module_revision bigint;
 current_version integer:=0; unchanged boolean:=false;
begin
 if p_scope is null or p_scope !~ '^[0-9a-f]{64}$' or p_day is null
    or p_day >= (now() at time zone 'America/Sao_Paulo')::date or p_general=p_checkout
    or p_start is null or p_end is null or p_end<=p_start or p_end>now()
    or (p_start at time zone 'America/Sao_Paulo')::date<>p_day
    or (p_end at time zone 'America/Sao_Paulo')::date<>p_day
    or p_start+interval '168 hours'<=clock_timestamp() then return null; end if;
 if save and (p_decision not in ('checked','recheck','unclear','reopened')
    or p_expected is null or p_expected !~ '^[0-9a-f]{64}$' or p_version is null or p_version<0
    or (p_units is not null and (p_decision not in ('checked','recheck') or p_units not between 0 and 9999))) then return null; end if;
 -- Same member rule as review_monitoria_event. Server-only invoker receives
 -- the verified Auth principal, never an ID from the action form.
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor)
 then return null; end if;
 if save then
  -- Serialize with the existing daily importer, which takes FOR UPDATE on
  -- this exact module. Never lock a different tenant or hold locks on view.
  perform 1 from public.agent_pdv_modules where id=p_module and organization_id=p_org and site_id=p_site for share;
  if not found then return null; end if;
  perform 1 from public.operational_sessions where id=p_session and organization_id=p_org
   and site_id=p_site and camera_id=p_general for update;
  if not found then return null; end if;
  perform 1 from public.operational_session_events c join public.events e on c.event_id=e.id
   where c.session_id=p_session and c.organization_id=p_org and e.organization_id=p_org
   and e.site_id=p_site and e.camera_id=p_general order by e.id for share of c,e;
  if not found then return null; end if;
 end if;
 select m.revision into module_revision from public.agent_pdv_modules m
 join public.agent_pdv_terminals t on t.module_id=m.id and t.terminal_id=p_terminal and t.camera_id=p_checkout
 where m.id=p_module and m.organization_id=p_org and m.site_id=p_site and m.provider='onii'
 and m.enabled and not m.paused and m.activated_at<=p_start and (m.sales_visible_from is null or m.sales_visible_from<=p_start) and m.config->>'kind'='onii_daily_file_v1'
 and m.config->'oniiVisitReview' @> '{"version":1,"enabled":true}'::jsonb;
 if not found then return null; end if;
 select * into s from public.operational_sessions where id=p_session and organization_id=p_org and site_id=p_site
  and camera_id=p_general and started_at=p_start and ended_at=p_end and chapter_count between 1 and 128
  and status in ('completed','closed_by_inactivity') and session_type in ('visitor_stay','customer_service');
 if not found then return null; end if;
 select count(*), (array_agg(e.id order by e.expires_at,e.id))[1],least(min(e.expires_at),p_start+interval '168 hours'),
  encode(sha256(convert_to(jsonb_agg(jsonb_build_array(c.id,c.event_id,c.chapter_order,c.chapter_type,e.profile_version,
   e.started_at,e.ended_at,e.human_verdict,e.corrected_event_type,e.updated_at) order by c.chapter_order,c.id)::text,'UTF8')),'hex')
 into visible,anchor,expiry,evidence
 from public.operational_session_events c join public.events e on c.event_id=e.id and e.operational_session_id=c.session_id
 where c.organization_id=p_org and c.session_id=p_session and e.organization_id=p_org and e.site_id=p_site
 and e.camera_id=p_general and e.profile_id=p_profile and e.deleted_at is null and e.expires_at>clock_timestamp()
 and e.human_verdict is distinct from 'irrelevant';
 if visible<>s.chapter_count or anchor is null or expiry<=clock_timestamp() then return null; end if;
 -- Include every row and the actual receipt revision, not just the latest
 -- import timestamp or number of orders. No fact or sale ID is stored or returned.
 select count(*),encode(sha256(convert_to(string_agg(encode(sha256(convert_to(
   jsonb_build_array(f.sale_id,f.review_channel,f.fact,r.revision,r.receipt)::text,'UTF8')),'hex'),'' order by f.sale_id),'UTF8')),'hex')
 into total,facts from public.onii_daily_facts f left join public.agent_pdv_receipts r
 on r.module_id=f.module_id and r.sale_id=f.sale_id and r.terminal_id=p_terminal
 where f.module_id=p_module and f.local_date=p_day;
 if total<1 or total>=1000 or facts is null then return null; end if;
 revision:=encode(sha256(convert_to(jsonb_build_array('rubi-period-human-v1',p_scope,p_org,p_site,p_general,p_checkout,
  p_module,module_revision,p_terminal,p_day,p_session,s.status,s.session_type,s.started_at,s.ended_at,s.chapter_count,
  s.updated_at,evidence,facts)::text,'UTF8')),'hex');
 reviewer:=encode(sha256(convert_to(p_org::text||':'||p_session::text||':'||p_actor::text,'UTF8')),'hex');
 select * into prev from private.rubi_period_human_reviews h
 where h.session_id=p_session and h.organization_id=p_org and h.module_id=p_module
 order by h.version desc limit 1;
 if found then
  current_version:=prev.version;
  unchanged:=prev.source_revision=revision and prev.expires_at>clock_timestamp();
 end if;
 if save then
  if p_expected<>revision then return jsonb_build_object('state','conflict'); end if;
  if unchanged and prev.actor_ref=reviewer and prev.decision=p_decision and prev.visual_units is not distinct from p_units
     and p_version in (current_version,current_version-1) then return jsonb_build_object('state','saved'); end if;
  if p_version<>current_version or (p_decision='reopened' and (not unchanged or prev.decision='reopened'))
    then return jsonb_build_object('state','conflict'); end if;
  if expiry<=clock_timestamp() or not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor)
   then return null; end if;
  insert into private.rubi_period_human_reviews(session_id,version,organization_id,module_id,local_date,source_revision,
    retention_event,actor_ref,decision,visual_units,expires_at)
   values(p_session,current_version+1,p_org,p_module,p_day,revision,anchor,reviewer,p_decision,p_units,expiry)
   on conflict do nothing;
  if not found then return jsonb_build_object('state','conflict'); end if;
  -- Bounded expiry cleanup piggybacks on real writes. Source deletion also
  -- cascades when nobody visits the UI. No new job; reads never write.
  delete from private.rubi_period_human_reviews h where (h.session_id,h.module_id,h.version) in
   (select d.session_id,d.module_id,d.version from private.rubi_period_human_reviews d where d.organization_id=p_org
    and d.module_id=p_module and d.expires_at<=now() order by d.expires_at limit 64);
  return jsonb_build_object('state','saved');
 end if;
 return jsonb_build_object('state','ready','source',revision,'version',current_version,'changed',current_version>0 and not unchanged,
  'decision',case when unchanged then prev.decision end,'units',case when unchanged then prev.visual_units end,
  'recordedAt',case when unchanged then prev.recorded_at end);
end $review$;
revoke all on function public.rubi_period_human_review_v1(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer) from public,anon,authenticated;
grant execute on function public.rubi_period_human_review_v1(uuid,uuid,uuid,uuid,uuid,text,uuid,uuid,uuid,date,timestamptz,timestamptz,text,text,integer,text,integer) to service_role;
