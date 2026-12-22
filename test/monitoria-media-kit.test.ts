import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { mediaCategories, mediaVariants, mediaFilename, mediaAsset, mediaManifest } from "../src/lib/media-kit";
import { dashboardNavigationGroups } from "../app/dashboard/dashboard-navigation";

test("media catalog contains exactly 20 original variants and is immediately after Equipe", () => {
  const names = mediaCategories.flatMap(c => mediaVariants.map(v => mediaFilename(c, v)));
  assert.equal(new Set(names).size, 20);
  assert.deepEqual([...names].sort(), Object.keys(mediaManifest).sort());
  for (const name of names) {
    assert.ok(mediaAsset(name));
    assert.match(mediaAsset(name)!.sha256, /^[0-9a-f]{64}$/);
  }
  for (const invalid of ["../secret.pdf", "constructor", "__proto__", "MonitorIA_KitCompleto_A4_Claro.pdf/"]) {
    assert.equal(mediaAsset(invalid), null);
  }
  const settings = dashboardNavigationGroups.settings.items;
  assert.equal(settings[settings.findIndex(item => item.id === "team") + 1]?.id, "media");
});

test("Configurações: Conexões fica depois de Mídia e possui rota ativa própria", () => {
  const settings = dashboardNavigationGroups.settings.items;
  const connections = settings[settings.findIndex(item => item.id === "media") + 1];
  const path = "/dashboard/profile/mcp-connections";
  assert.equal(connections?.label, "Conexões");
  assert.equal(connections?.href, path);
  assert.ok(connections?.exactPaths?.includes(path));
  assert.ok(settings.find(item => item.id === "company")?.excludePrefixes?.includes(path));
  assert.match(readFileSync("app/dashboard/profile/mcp-connections/page.tsx", "utf8"), /<DashboardSectionTabs group="settings"\s*\/>/);
});

test("media SQL: private originals, paid-current membership only, no role bypass", async () => {
  const db = new PGlite();
  const user = "00000000-0000-4000-8000-000000000001";
  const org = "00000000-0000-4000-8000-000000000002";
  const other = "00000000-0000-4000-8000-000000000003";
  const camera = "00000000-0000-4000-8000-000000000004";
  const invoice = "00000000-0000-4000-8000-000000000005";
  const filename = "MonitorIA_KitCompleto_A4_Claro.pdf";
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.organization_members(user_id uuid, organization_id uuid);
      CREATE TABLE public.camera_subscriptions(organization_id uuid,camera_id uuid,status text,current_period_start timestamptz,current_period_end timestamptz);
      CREATE TABLE public.billing_invoices(id uuid,organization_id uuid,status text,paid_at timestamptz,total_cents int,metadata jsonb,service_period_start timestamptz,service_period_end timestamptz);
      CREATE TABLE public.billing_invoice_items(invoice_id uuid,organization_id uuid,camera_id uuid,item_type text,total_amount_cents int,quantity int,service_start timestamptz,service_end timestamptz);
      CREATE TABLE public.vip_contracts(organization_id uuid,invoice_id uuid,status text,activated_at timestamptz,paid_at timestamptz,base_period_start timestamptz,base_period_end timestamptz,base_amount_cents int);
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
    `);
    await db.exec(readFileSync("supabase/migrations/20261217030642_monitoria_media_kit.sql", "utf8"));
    await db.query("INSERT INTO public.organization_members VALUES ($1,$2)", [user,org]);
    await db.query("INSERT INTO public.monitoria_media_assets VALUES ($1,convert_to('%PDF-fixture','UTF8'),encode(sha256(convert_to('%PDF-fixture','UTF8')),'hex'))", [filename]);
    await db.query("INSERT INTO public.camera_subscriptions VALUES ($1,$2,'active',now()-interval '1 day',now()+interval '1 day')", [org,camera]);
    await db.query("INSERT INTO public.billing_invoices VALUES ($1,$2,'pending',NULL,24990,'{}',now()-interval '1 day',now()+interval '1 day')", [invoice,org]);
    await db.query("INSERT INTO public.billing_invoice_items VALUES ($1,$2,$3,'camera_subscription',24990,1,NULL,NULL)", [invoice,org,camera]);
    const access = async (u = user, o = org) => (await db.query<{ ok: boolean }>("SELECT public.monitoria_media_access($1,$2) AS ok",[u,o])).rows[0]!.ok;
    const download = async (u = user, o = org, name = filename) => (await db.query<{ data: string | null }>("SELECT public.monitoria_media_download($1,$2,$3) AS data",[u,o,name])).rows[0]!.data;
    assert.equal(await access(), false, "active camera with unconfirmed payment");
    assert.equal(await download(), null);
    await db.exec("UPDATE public.billing_invoices SET status='paid', paid_at=now(), total_cents=0");
    assert.equal(await access(), false, "free invoice");
    await db.exec("UPDATE public.billing_invoices SET total_cents=24990,metadata='{\"complimentary\":true}'");
    assert.equal(await access(), false, "complimentary invoice");
    await db.exec("UPDATE public.billing_invoices SET metadata='{}'");
    assert.equal(await access(), true);
    assert.equal(Buffer.from((await download())!, "base64").toString(), "%PDF-fixture");
    assert.equal(await download(user,org,"invalid.pdf"), null);
    assert.equal(await download(other,org), null, "wrong member");
    assert.equal(await download(user,other), null, "wrong organization");
    await db.exec("UPDATE public.billing_invoice_items SET service_end=now()-interval '1 second'");
    assert.equal(await access(), false, "expired invoice item");
    await db.exec("UPDATE public.billing_invoice_items SET service_end=NULL; UPDATE public.camera_subscriptions SET status='cancelled'");
    assert.equal(await access(), false, "cancelled subscription");
    await db.query("INSERT INTO public.vip_contracts VALUES ($1,$2,'active',now(),now(),now()-interval '1 day',now()+interval '1 day',24990)",[org,invoice]);
    assert.equal(await access(), true, "paid active VIP");
    await db.exec("UPDATE public.vip_contracts SET base_period_end=now()-interval '1 second'");
    assert.equal(await access(), false, "expired VIP");
    await db.exec("UPDATE public.vip_contracts SET base_period_end=now()+interval '1 day'");
    await db.exec("SET ROLE service_role");
    assert.ok(await download(), "server-only role can read paid media");
    await db.exec("RESET ROLE");
    for (const role of ["anon","authenticated"]) {
      await db.exec("SET ROLE " + role);
      await assert.rejects(db.query("SELECT * FROM public.monitoria_media_assets"), /permission denied/);
      await assert.rejects(access(), /permission denied/);
      await assert.rejects(download(), /permission denied/);
      await db.exec("RESET ROLE");
    }
    await db.exec("DELETE FROM public.organization_members");
    assert.equal(await download(), null, "removed membership revokes direct download");
  } finally {
    await db.close();
  }
});
