import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("partner hub reuses membership, enforces role and records eligible net receipts and refunds", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE partner_programs(id uuid PRIMARY KEY, product text, status text);
      CREATE TABLE partners(id uuid PRIMARY KEY, company_name text);
      CREATE TABLE partner_memberships(id uuid PRIMARY KEY, program_id uuid, status text, partner_id uuid);
      CREATE TABLE partner_links(membership_id uuid, program_id uuid, slug text, code text, status text);
      CREATE TABLE partner_referrals(id uuid PRIMARY KEY, membership_id uuid, program_id uuid, status text);
      CREATE FUNCTION public.partner_record_referral(code text,reference text) RETURNS uuid LANGUAGE sql AS $mock$
        SELECT '00000000-0000-0000-0000-000000000021'::uuid WHERE reference LIKE 'monitoria:organization:%'
      $mock$;
      GRANT SELECT,UPDATE ON partner_links TO service_role;
      GRANT SELECT ON partners,partner_programs,partner_memberships,partner_links,partner_referrals TO service_role;
      INSERT INTO partners VALUES ('00000000-0000-0000-0000-000000000071','Parceiro teste');
      INSERT INTO partner_programs VALUES ('00000000-0000-0000-0000-000000000001','monitoria_vip','active'),
        ('00000000-0000-0000-0000-000000000002','conviteia','active');
      INSERT INTO partner_memberships VALUES ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','active','00000000-0000-0000-0000-000000000071'),
        ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000002','active','00000000-0000-0000-0000-000000000071');
      INSERT INTO partner_links VALUES ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','parceiro','1234567890abcdef12345678','active');
      INSERT INTO partner_referrals VALUES ('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','converted'),
        ('00000000-0000-0000-0000-000000000022','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000002','converted');
    `);
    await db.exec(fs.readFileSync(new URL("../docs/operations/monitoria-2/partner-hub-candidate.sql", import.meta.url), "utf8"));
    const uuid = (suffix: string) => `00000000-0000-0000-0000-0000000000${suffix}`;

    await db.exec("SET ROLE authenticated");
    await assert.rejects(() => db.query("SELECT monitoria_partner_dashboard($1)", [uuid("41")]), { code: "42501" });
    await assert.rejects(() => db.query("SELECT monitoria_partner_admin_list()"), { code: "42501" });
    await assert.rejects(() => db.query("SELECT monitoria_approve_partner_principal($1,$2,$3)", [uuid("11"),uuid("41"),uuid("99")]), { code: "42501" });
    await db.exec("SET ROLE service_role");
    const approve = async (member: string, account: string) => (await db.query<{ accepted: boolean }>("SELECT monitoria_approve_partner_principal($1,$2,$3) AS accepted",[uuid(member),uuid(account),uuid("99")])).rows[0].accepted;
    assert.equal(await approve("12","41"), false);
    assert.equal(await approve("11","41"), true);
    assert.equal(await approve("11","41"), true);
    assert.equal(await approve("11","42"), false);
    const listed = (await db.query<{ members: {companyName: string; linkedUser: string}[] }>("SELECT monitoria_partner_admin_list() AS members")).rows[0].members;
    assert.deepEqual(listed.map(member => [member.companyName,member.linkedUser]), [["Parceiro teste",uuid("41")]]);
    const attribution = (owner: string, code = "1234567890abcdef12345678") =>
      db.query<{ attribution: string | null }>("SELECT monitoria_capture_partner_referral($1,$2,$3) AS attribution", [code, uuid("81"), uuid(owner)]);
    assert.equal((await attribution("41")).rows[0].attribution, null);
    assert.equal((await attribution("42", "a".repeat(24))).rows[0].attribution, null);
    assert.equal((await attribution("42")).rows[0].attribution, uuid("21"));
    await assert.rejects(() => db.query("SELECT monitoria_set_partner_agreement($1,$2,4010,current_date,'Contrato autorizado')", [uuid("11"), uuid("99")]));
    await db.query("SELECT monitoria_set_partner_agreement($1,$2,500,(now() AT TIME ZONE 'America/Sao_Paulo')::date,'Contrato autorizado')", [uuid("11"), uuid("99")]);
    const receipt = (number: string, referral: string, type: string, amount: number) => db.query<{ accepted: boolean }>(
      "SELECT monitoria_record_partner_receipt($1,$2,$3,clock_timestamp(),$4,$5) AS accepted", [uuid(number), uuid("91"), uuid(referral), type, amount]);
    assert.equal((await receipt("31", "21", "recurring", 3990)).rows[0].accepted, true);
    assert.equal((await receipt("31", "21", "recurring", 3990)).rows[0].accepted, false);
    assert.equal((await receipt("32", "22", "recurring", 3990)).rows[0].accepted, false);
    assert.equal((await receipt("33", "21", "guided_installation", 29990)).rows[0].accepted, true);
    await db.query("SELECT monitoria_record_partner_refund($1,$2,1000)", [uuid("51"), uuid("31")]);
    const get = async (user: string) => (await db.query<{ dashboard: { balances: { pending: number; paid: number; refundDebits: number }; payments: { amountCents: number }[] } | null }>(
      "SELECT monitoria_partner_dashboard($1) AS dashboard", [uuid(user)])).rows[0].dashboard;
    const dashboard = await get("41");
    assert.equal(dashboard?.balances.pending, 30140);
    assert.deepEqual(dashboard?.payments.map((payment) => payment.amountCents).sort((a, b) => a - b), [150, 29990]);
    await db.query("UPDATE monitoria_partner_payment_entries SET state='available' WHERE receipt_line_id=$1", [uuid("31")]);
    await db.query("SELECT monitoria_confirm_partner_payout($1,$2)", [uuid("31"), uuid("61")]);
    await db.query("SELECT monitoria_record_partner_refund($1,$2,2990)", [uuid("52"), uuid("31")]);
    const afterPayout = await get("41");
    assert.equal(afterPayout?.balances.paid, 150);
    assert.equal(afterPayout?.balances.refundDebits, 150);
    assert.equal(await get("42"), null);
  } finally {
    await db.close();
  }
});
