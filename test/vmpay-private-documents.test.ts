import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { vmpayDocuments } from "../src/lib/help/vmpay";

test("VMpay downloads only approved documents, validates session, MFA and original integrity", () => {
  assert.deepEqual(vmpayDocuments.map(d => d.filename), ["cartao-cnpj-bigcorps.pdf", "contrato-social-bigcorps.pdf"]);
  for (const d of vmpayDocuments) { assert.ok(d.bytes > 5); assert.match(d.sha256, /^[0-9a-f]{64}$/); }
  const route = readFileSync("app/dashboard/support/documentos-vmpay/[document]/route.ts", "utf8");
  assert.match(route, /getClaims\(\)/);
  assert.match(route, /get_current_user_auth_settings/);
  assert.match(route, /aal2/);
  assert.match(route, /getCurrentOrganization\(userId\)/);
  assert.match(route, /monitoria_vmpay_document_download/);
  assert.match(route, /file\.sha256/);
  assert.match(route, /attachment; filename=/);
  assert.match(route, /private, no-store/);
  assert.doesNotMatch(route, /MONITORIA_VMPAY_DOCUMENT_USER_IDS|monitoria_media_download|createSignedUrl/);
});

test("VMpay originals are private and require customer membership without a paid-plan gate", async () => {
  const db = new PGlite();
  const user = "00000000-0000-4000-8000-000000000001";
  const org = "00000000-0000-4000-8000-000000000002";
  const other = "00000000-0000-4000-8000-000000000003";
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE public.organization_members(user_id uuid, organization_id uuid);
      GRANT SELECT ON public.organization_members TO service_role;
    `);
    await db.exec(readFileSync("supabase/migrations/20261218180654_monitoria_vmpay_private_documents.sql", "utf8"));
    await db.query("INSERT INTO public.organization_members VALUES ($1,$2)", [user,org]);
    for (const {filename} of vmpayDocuments) {
      await db.query("INSERT INTO public.monitoria_vmpay_documents VALUES ($1,convert_to('%PDF-fixture','UTF8'),encode(sha256(convert_to('%PDF-fixture','UTF8')),'hex'))", [filename]);
    }
    const download = async (u = user, o = org, name = "cartao-cnpj-bigcorps.pdf") =>
      (await db.query<{data: string | null}>("SELECT public.monitoria_vmpay_document_download($1,$2,$3) AS data", [u,o,name])).rows[0]!.data;
    await db.exec("SET ROLE service_role");
    for (const {filename} of vmpayDocuments) {
      assert.equal(Buffer.from((await download(user,org,filename))!, "base64").toString(), "%PDF-fixture");
    }
    assert.equal(await download(other,org), null);
    assert.equal(await download(user,other), null);
    assert.equal(await download(user,org,"../private.pdf"), null);
    await db.exec("RESET ROLE");
    for (const role of ["anon","authenticated"]) {
      await db.exec("SET ROLE " + role);
      await assert.rejects(db.query("SELECT * FROM public.monitoria_vmpay_documents"), /permission denied/);
      await assert.rejects(download(), /permission denied/);
      await db.exec("RESET ROLE");
    }
    await db.exec("DELETE FROM public.organization_members");
    assert.equal(await download(), null);
  } finally {
    await db.close();
  }
});
