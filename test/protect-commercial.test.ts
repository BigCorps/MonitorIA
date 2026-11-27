import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("Protect grouped settlement preserves tenant isolation, prepaid time and delivery idempotency", async () => {
  const db = new PGlite();
  const org = "10000000-0000-4000-8000-000000000001";
  const other = "10000000-0000-4000-8000-000000000002";
  const owner = "20000000-0000-4000-8000-000000000001";
  const viewer = "20000000-0000-4000-8000-000000000002";
  const monthly = "30000000-0000-4000-8000-000000000001";
  const annual = "30000000-0000-4000-8000-000000000002";
  const foreign = "30000000-0000-4000-8000-000000000003";

  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create schema private;
      grant usage on schema private to authenticated;
      create table auth.users(id uuid primary key);
      create type public.organization_role as enum ('owner','admin','viewer');
      create table public.organizations(id uuid primary key);
      create table public.organization_members(organization_id uuid, user_id uuid, role public.organization_role);
      create table public.sites(id uuid primary key, organization_id uuid);
      create function private.is_org_member(target uuid) returns boolean language sql security definer as
        $$select exists(select from public.organization_members where organization_id = target and user_id = current_setting('test.actor')::uuid)$$;
      create function private.has_org_role(target uuid, roles public.organization_role[]) returns boolean language sql security definer as
        $$select exists(select from public.organization_members where organization_id = target and user_id = current_setting('test.actor')::uuid and role = any(roles))$$;
      create function public.current_session_meets_mfa_policy() returns boolean language sql stable as
        $$select current_setting('test.aal', true) = 'aal2'$$;
      grant select on public.organization_members, public.sites to service_role;
      grant update on public.sites to service_role;
    `);
    await db.exec(await readFile(new URL("../supabase/migrations/20261127184939_protect_commercial_foundation.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261127190433_protect_commercial_mfa.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../supabase/migrations/20261127190946_protect_pix_checkout.sql", import.meta.url), "utf8"));
    await db.query("insert into public.organizations values ($1), ($2)", [org, other]);
    await db.query("insert into auth.users values ($1), ($2)", [owner, viewer]);
    await db.query("insert into public.organization_members values ($1,$2,'owner'), ($3,$4,'viewer')", [org, owner, other, viewer]);
    await db.query("insert into public.sites values ($1,$4), ($2,$4), ($3,$5)", [monthly, annual, foreign, org, other]);
    await db.exec("set role service_role");

    const order = async (sites: object[], actor = owner, request = randomUUID()) => {
      const { rows } = await db.query<{ id: string }>("select public.protect_create_order($1,$2,$3,$4) as id",
        [actor, org, request, JSON.stringify(sites)]);
      return rows[0].id;
    };
    const selection = [{ site_id: monthly, plan: "monthly", amount_cents: 1 }, { site_id: annual, plan: "annual" }];
    await assert.rejects(() => order([{ site_id: foreign, plan: "monthly" }]), /protect_invalid_order/);
    await assert.rejects(() => order([selection[0], selection[0]]), /protect_invalid_order/);
    await assert.rejects(() => order(selection, viewer), /protect_order_forbidden/);
    const request = randomUUID();
    const id = await order(selection, owner, request);
    assert.equal(await order(selection.toReversed(), owner, request), id);
    await assert.rejects(() => order([selection[0]], owner, request), /protect_order_request_mismatch/);
    await db.query("update public.protect_orders set created_at = '2026-01-30' where id = $1", [id]);
    const claim = async (organization: string, actor: string) => {
      const { rows } = await db.query<{ claimed: boolean }>("select public.protect_claim_pix_charge($1,$2,$3) as claimed",
        [id, organization, actor]);
      return rows[0].claimed;
    };
    await assert.rejects(() => claim(other, viewer), /protect_order_forbidden/);
    assert.equal(await claim(org, owner), true);
    assert.equal(await claim(org, owner), false);
    const activate = async (paymentOrder: string, reference: string, amount: number, paidAt: string) => {
      const { rows } = await db.query<{ applied: boolean }>(
        "select public.protect_apply_confirmed_payment($1,'pix',$2,$3,$4) as applied", [paymentOrder, reference, amount, paidAt],
      );
      return rows[0].applied;
    };
    await assert.rejects(() => activate(id, "payment-1", 1, "2026-01-31T15:00:00Z"), /protect_payment_mismatch/);
    assert.equal(await activate(id, "payment-1", 54980, "2026-01-31T15:00:00Z"), true);
    assert.equal(await activate(id, "payment-1", 54980, "2026-01-31T15:00:00Z"), false);
    const second = await order([{ site_id: monthly, plan: "monthly" }]);
    await db.query("update public.protect_orders set created_at = '2026-02-01T14:00:00Z' where id = $1", [second]);
    await assert.rejects(() => activate(second, "payment-1", 4990, "2026-02-01T15:00:00Z"), /duplicate key/);
    assert.equal(await activate(second, "payment-2", 4990, "2026-02-01T15:00:00Z"), true);

    const active = await db.query<{ site_id: string; paid_until: Date }>("select site_id, paid_until from public.protect_subscriptions order by site_id");
    assert.deepEqual(active.rows.map(r => [r.site_id, r.paid_until.toISOString()]), [
      [monthly, "2026-03-28T15:00:00.000Z"], [annual, "2027-01-31T15:00:00.000Z"],
    ]);
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('test.aal','aal2',false)");
    await db.query("select set_config('test.actor',$1,false)", [viewer]);
    assert.equal((await db.query("select site_id from public.protect_subscriptions")).rows.length, 0);
    await assert.rejects(() => db.query("select txid from public.protect_pix_charges"), /permission denied/);
    await assert.rejects(() => claim(org, owner), /permission denied/);
    await assert.rejects(() => activate(second, "payment-2", 4990, "2026-02-01T15:00:00Z"), /permission denied/);
    await db.query("select set_config('test.actor',$1,false)", [owner]);
    assert.equal((await db.query("select site_id from public.protect_subscriptions")).rows.length, 2);
    assert.equal((await db.query("select id from public.protect_orders")).rows.length, 2);
    await db.query("select set_config('test.aal','aal1',false)");
    assert.equal((await db.query("select site_id from public.protect_subscriptions")).rows.length, 0);
    assert.equal((await db.query("select id from public.protect_orders")).rows.length, 0);
    assert.equal((await db.query("select site_id from public.protect_order_sites")).rows.length, 0);
  } finally {
    await db.close();
  }
});
