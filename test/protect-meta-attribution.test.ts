import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Protect attribution survives verified signup, shares event ID and respects consent", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema private;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
      create table public.organizations(id uuid primary key,created_by uuid,slug text,created_at timestamptz default now());
      create table private.protect_signup_requests(nonce uuid primary key,email_sha256 text,expires_at timestamptz);
      create table private.protect_onboarding_profiles(user_id uuid primary key,organization_id uuid,camera_setup_started_at timestamptz);
      create table public.marketing_commercial_events(id uuid primary key default gen_random_uuid(),event_key text unique,event_name text,source_type text,source_id uuid,organization_id uuid,measurement_consent boolean default false,attributes jsonb default '{}',occurred_at timestamptz default now());
      create table public.marketing_delivery_outbox(commercial_event_id uuid,destination text,unique(commercial_event_id,destination));
      create function private.require_monitoria_service_role() returns void language plpgsql as $$begin if current_setting('role') <> 'service_role' then raise exception 'unauthorized'; end if; end$$;
      create function public.protect_reserve_signup(p_email text,p_nonce uuid) returns void language plpgsql security definer as $$begin
        perform private.require_monitoria_service_role();
        insert into private.protect_signup_requests values(p_nonce,encode(sha256(convert_to(lower(p_email),'UTF8')),'hex'),now()+interval '15 minutes'); end$$;
      create function private.protect_capture_signup() returns trigger language plpgsql as $$begin return new; end$$;
      create trigger protect_capture_signup after insert on auth.users for each row execute function private.protect_capture_signup();
      create function public.protect_begin_workspace(p_actor uuid,p_site_name text,p_expected_org uuid) returns void language plpgsql security definer as $$
      declare org uuid:=gen_random_uuid(); begin
        perform private.require_monitoria_service_role();
        insert into public.organizations(id,created_by,slug) values(org,p_actor,'protect-'||org::text);
        insert into public.marketing_commercial_events(event_key,event_name,source_type,source_id,organization_id)
        values('organization:'||org::text||':CompleteRegistration','CompleteRegistration','organizations',org,org);
        insert into private.protect_onboarding_profiles(user_id,organization_id) values(p_actor,org)
        on conflict(user_id) do update set organization_id=excluded.organization_id where protect_onboarding_profiles.organization_id is null;
      end$$;
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261206213700_protect_meta_attribution.sql",import.meta.url),"utf8"));
    const register = async (consent:string,workspaceChoice:string) => {
      const id=randomUUID(), nonce=randomUUID(), email=id+"@example.test";
      await db.exec("set role service_role");
      await db.query("select public.protect_reserve_signup_attribution($1,$2,$3)",[email,nonce,JSON.stringify({consent,utm_content:"monitoria_protect_01",fbclid:"synthetic",fbp:"fb.1.123.456",fbc:"fb.1.123.synthetic"})]);
      await db.exec("reset role");
      await db.query("insert into auth.users values($1,$2,now(),$3)",[id,email,JSON.stringify({protect_signup_nonce:nonce})]);
      await db.exec("set role service_role");
      await db.query("select public.protect_begin_workspace_attributed($1,'Loja teste',null,$2)",[id,JSON.stringify({consent:workspaceChoice})]);
      await db.exec("reset role");
      const result=await db.query<{event_key:string,organization_id:string,measurement_consent:boolean,attributes:Record<string,string>,queued:number}>(
        "select e.event_key,e.organization_id,e.measurement_consent,e.attributes,(select count(*)::int from public.marketing_delivery_outbox d where d.commercial_event_id=e.id and d.destination='meta') queued from public.marketing_commercial_events e join public.organizations o on o.id=e.organization_id where o.created_by=$1",[id]);
      assert.equal(result.rows.length,1);
      const event=result.rows[0];
      assert.equal(event.event_key,"protect:organization:"+event.organization_id+":CompleteRegistration");
      assert.equal(event.attributes.content_category,"monitoria_protect");
      return event;
    };
    const granted=await register("granted","unset");
    assert.equal(granted.measurement_consent,true);
    assert.equal(granted.attributes.utm_content,"monitoria_protect_01");
    assert.equal(granted.attributes.fbc,"fb.1.123.synthetic");
    assert.match(granted.attributes.em,/^[a-f0-9]{64}$/);
    assert.equal(granted.queued,1);
    const denied=await register("granted","denied");
    assert.equal(denied.measurement_consent,false);
    assert.equal(denied.attributes.fbclid,undefined);
    assert.equal(denied.attributes.em,undefined);
    assert.equal(denied.queued,0);
    await db.exec("set role authenticated");
    await assert.rejects(()=>db.query("select public.protect_reserve_signup_attribution('x@example.test',$1,'{}')",[randomUUID()]),/permission denied/);
  } finally { await db.close(); }
});
