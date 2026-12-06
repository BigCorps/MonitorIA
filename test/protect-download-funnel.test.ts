import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID,createHash } from "node:crypto";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Protect download and real trial preserve attribution without duplicate or unauthorized conversions",async()=>{
  const db=new PGlite();
  try{
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema private;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create table public.organizations(id uuid primary key,created_by uuid);
      create table private.protect_onboarding_profiles(user_id uuid primary key,organization_id uuid,attribution jsonb);
      create table public.protect_site_demonstrations(organization_id uuid,site_id uuid,started_at timestamptz,primary key(organization_id,site_id));
      create table public.marketing_commercial_events(id uuid primary key default gen_random_uuid(),event_key text unique,event_name text,source_type text,source_id uuid,organization_id uuid,measurement_consent boolean,attributes jsonb,occurred_at timestamptz default now());
      create table public.marketing_delivery_outbox(commercial_event_id uuid,destination text,unique(commercial_event_id,destination));
      create function private.require_monitoria_service_role() returns void language plpgsql as $$begin if current_setting('role') <> 'service_role' then raise exception 'unauthorized'; end if; end$$;
      create function private.test_queue() returns trigger language plpgsql as $$begin if new.measurement_consent then insert into public.marketing_delivery_outbox values(new.id,'meta') on conflict do nothing; end if; return new; end$$;
      create trigger queue after insert on public.marketing_commercial_events for each row execute function private.test_queue();
    `);
    const prior=await readFile(new URL("../supabase/migrations/20261206213700_protect_meta_attribution.sql",import.meta.url),"utf8");
    const sanitizer=prior.slice(prior.indexOf("create or replace function private.protect_sanitize_attribution"),prior.indexOf("create or replace function public.protect_reserve_signup_attribution"));
    await db.exec(sanitizer);
    await db.exec(await readFile(new URL("../supabase/migrations/20261206215500_protect_download_funnel.sql",import.meta.url),"utf8"));
    const email="owner@example.test", id=randomUUID(), actor=randomUUID(),org=randomUUID(),site=randomUUID();
    const attrs={consent:"granted",utm_content:"monitoria_protect_01",fbp:"fb.1.123.456",fbc:"fb.1.123.example",fbclid:"example"};
    await db.exec("set role service_role");
    for(let i=0;i<2;i++)await db.query("select public.protect_record_download($1,$2,$3,$4)",[id," OWNER@example.test ",JSON.stringify(attrs),"Test agent"]);
    const exists=await db.query<{ok:boolean}>("select public.protect_download_exists($1) ok",[id]);
    assert.equal(exists.rows[0].ok,true);
    await db.exec("reset role");
    await db.query("insert into auth.users values($1,$2,now())",[actor,email]);
    await db.query("insert into public.organizations values($1,$2)",[org,actor]);
    const rows=()=>db.query<{event_key:string,event_name:string,measurement_consent:boolean,attributes:Record<string,string>}>("select event_key,event_name,measurement_consent,attributes from public.marketing_commercial_events order by occurred_at,event_name");
    assert.equal((await rows()).rows.length,1);
    await db.query("insert into public.protect_site_demonstrations values($1,$2,now()) on conflict do nothing",[org,site]);
    await db.query("insert into public.protect_site_demonstrations values($1,$2,now()) on conflict do nothing",[org,site]);
    const events=(await rows()).rows;
    assert.equal(events.length,2);
    const lead=events.find(e=>e.event_name==="Lead")!;
    const trial=events.find(e=>e.event_name==="StartTrial")!;
    assert.equal(lead.event_key,"protect:download:"+id+":Lead");
    assert.equal(lead.attributes.content_name,"download_protect");
    assert.equal(lead.attributes.client_user_agent,"Test agent");
    assert.equal(trial.event_key,"protect:site:"+site+":StartTrial");
    for(const e of [lead,trial]){
      assert.equal(e.attributes.content_category,"monitoria_protect");
      assert.equal(e.attributes.em,createHash("sha256").update(email).digest("hex"));
      assert.equal(e.attributes.fbp,attrs.fbp);
      assert.equal(e.attributes.fbc,attrs.fbc);
      assert.equal(e.attributes.utm_content,attrs.utm_content);
      assert.equal(e.measurement_consent,true);
    }
    const denied=randomUUID();
    await db.exec("set role service_role");
    await db.query("select public.protect_record_download($1,$2,$3,$4)",[denied,email,JSON.stringify({...attrs,consent:"denied"}),"Test agent"]);
    await db.exec("reset role");
    await db.query("insert into public.protect_site_demonstrations values($1,$2,now())",[org,randomUUID()]);
    const deniedEvents=(await rows()).rows.filter(e=>!e.measurement_consent);
    assert.equal(deniedEvents.length,2);
    assert.ok(deniedEvents.every(e=>!e.attributes.em&&!e.attributes.fbc&&!e.attributes.fbclid));
    assert.equal((await db.query<{n:number}>("select count(*)::int n from public.marketing_delivery_outbox")).rows[0].n,2);
    await db.exec("set role anon");
    await assert.rejects(()=>db.query("select public.protect_record_download($1,$2,'{}','')",[randomUUID(),email]),/permission denied/);
  }finally{await db.close();}
});
