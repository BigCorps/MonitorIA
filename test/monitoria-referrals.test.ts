import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { partnerSnapshot, partnerApplication, adminMembership } from "../src/partners/partner-contract";
import { PGlite } from "@electric-sql/pglite";
import { referralsEnabled, referralWritesEnabled, referralAttributionEnabled, referralRoleAllowed, validatePartnerHubOrigin, parseNegotiatedPercent, productionHubHost } from "../src/partners/partner-gate";

test("independent flags are fail closed, never leak production data in preview", () => {
  assert.equal(referralsEnabled({}), false);
  assert.equal(referralWritesEnabled({ MONITORIA_REFERRALS_WRITES_ENABLED: "true" }), false);
  assert.equal(referralAttributionEnabled({ MONITORIA_REFERRALS_ENABLED: "true", MONITORIA_REFERRALS_ATTRIBUTION_ENABLED: "true" }), false);
  assert.equal(referralAttributionEnabled({ MONITORIA_REFERRALS_ENABLED: "true", MONITORIA_REFERRALS_WRITES_ENABLED: "true", MONITORIA_REFERRALS_ATTRIBUTION_ENABLED: "true", MONITORIA_REFERRAL_COOKIE_SECRET:"synthetic-referral-signing-key-0123456789" }), true);
  assert.equal(referralRoleAllowed("owner"), true);
  assert.equal(referralRoleAllowed("admin"), true);
  assert.equal(referralRoleAllowed("viewer"), false);
  assert.equal(referralRoleAllowed(undefined), false);
  const real = "https://" + productionHubHost;
  assert.throws(() => validatePartnerHubOrigin(real, { VERCEL_ENV: "preview" }));
  assert.equal(validatePartnerHubOrigin(real, { VERCEL_ENV: "production" }), real);
  assert.throws(() => validatePartnerHubOrigin("https://preview.supabase.co", { VERCEL_ENV: "production" }));
  assert.equal(validatePartnerHubOrigin("https://preview.supabase.co", { VERCEL_ENV: "preview" }), "https://preview.supabase.co");
  for (const value of ["http://preview.supabase.co","https://test.supabase.co.evil.com","https://test.supabase.co/path","https://user@test.supabase.co"]) assert.throws(() => validatePartnerHubOrigin(value, {}));
  for (const [value, result] of [["5",500],["40",4000],["27.55",2755],["4.99",null],["40.01",null],["5e0",null],["NaN",null]] as const) assert.equal(parseNegotiatedPercent(value), result);
});

test("real shared hub migration + candidate: controlled applications, isolation, first touch and ledger", async () => {
  const db = new PGlite();
  const uuid = (n: number) => "00000000-0000-0000-0000-" + n.toString().padStart(12,"0");
  const sql = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
  const run = async (query: string, args: unknown[] = []) => (await db.query(query,args)).rows;
  const one = async (query: string,args: unknown[]=[]) => (await run(query,args))[0] as Record<string, any>;
  try {
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE sdr_leads(id uuid primary key); CREATE TABLE sdr_opportunities(id uuid primary key);");
    // Exact shared hub migration from the minhAi repository; SDR prerequisites are stubbed.
    await db.exec(sql("./fixtures/partner-hub-base-20261007005406.sql"));
    await db.exec(sql("../docs/operations/referrals/partner-hub-candidate.sql"));
    const program = (await one("SELECT id FROM partner_programs WHERE product='monitoria_vip'")).id;
    const other = (await one("SELECT id FROM partner_programs WHERE product='conviteia'")).id;
    await run("INSERT INTO sdr_leads VALUES($1)",[uuid(1)]);
    await run("INSERT INTO sdr_opportunities VALUES($1)",[uuid(2)]);
    await run("INSERT INTO partners(id,company_name,origin_lead_id,origin_opportunity_id,cnpj) VALUES($1,'Parceiro A',$3,$4,'12345678000195'),($2,'Parceiro B',$3,$4,'11111111000102')",[uuid(10),uuid(11),uuid(1),uuid(2)]);
    await run("INSERT INTO partner_memberships(id,partner_id,program_id,status) VALUES($1,$3,$5,'active'),($2,$4,$5,'active'),($6,$3,$7,'active')",[uuid(20),uuid(21),uuid(10),uuid(11),program,uuid(22),other]);
    const codeA="a".repeat(24),codeB="b".repeat(24), otherCode="c".repeat(24);
    await run("INSERT INTO partner_links(membership_id,program_id,slug,code) VALUES($1,$4,'parceiro-a',$6),($2,$4,'parceiro-b',$7),($3,$5,'parceiro-a',$8)",[uuid(20),uuid(21),uuid(22),program,other,codeA,codeB,otherCode]);
    for (const role of ["anon","authenticated"]) {
      await db.exec("SET ROLE "+role);
      await assert.rejects(run("SELECT * FROM monitoria_partner_applications"), { code: "42501" });
      await assert.rejects(run("SELECT monitoria_partner_dashboard($1,$2)",[uuid(30),uuid(40)]), { code: "42501" });
      await assert.rejects(run("SELECT monitoria_request_partner_application($1,$2,'Org','a@test.com')",[uuid(30),uuid(40)]), { code: "42501" });
      await assert.rejects(run("SELECT monitoria_approve_partner_principal($1,$2,$3,$4)",[uuid(20),uuid(30),uuid(40),uuid(99)]), { code: "42501" });
      await assert.rejects(run("SELECT monitoria_partner_link('parceiro-a')"), { code: "42501" });
    }
    await db.exec("SET ROLE service_role");
    const request = (account: number, org: number) => one("SELECT monitoria_request_partner_application($1,$2,'Empresa','teste@example.com') ok",[uuid(account),uuid(org)]);
    const approve = (member: number,account: number,org=account+10) => one("SELECT monitoria_approve_partner_principal($1,$2,$3,$4) ok",[uuid(member),uuid(account),uuid(org),uuid(99)]);
    const get = (account: number,org=account+10) => one("SELECT monitoria_partner_dashboard($1,$2) d",[uuid(account),uuid(org)]);
    const capture = (code: string,org: number,owner: number,root=String(org).padStart(8,"0")) => one("SELECT monitoria_capture_partner_referral($1,$2,$3,$4,$5) id",[code,uuid(org),uuid(owner),root,uuid(99)]);
    assert.equal((await approve(20,30)).ok,false);
    assert.equal((await one("SELECT monitoria_partner_link('parceiro-a') code")).code,null);
    assert.equal((await request(30,40)).ok,true);
    assert.equal((await request(30,43)).ok,true);
    assert.equal((await one("SELECT count(*)::int n FROM monitoria_partner_applications WHERE monitoria_user=$1",[uuid(30)])).n,2);
    assert.equal((await request(31,40)).ok,false); // other account cannot duplicate the same company
    assert.equal((await approve(20,30,44)).ok,false); // nonexistent org never approves
    assert.equal((await approve(22,30)).ok,false);
    assert.equal((await approve(20,30)).ok,true);
    assert.equal((await approve(20,30)).ok,true);
    assert.equal((await get(30,43)).d,null); // same user, different company
    assert.equal((await approve(20,30,43)).ok,false); // membership cannot be linked twice
    await run("INSERT INTO partners(id,company_name,origin_lead_id,origin_opportunity_id,cnpj) VALUES($1,'Parceiro C',$2,$3,'22222222000100')",[uuid(12),uuid(1),uuid(2)]);
    await run("INSERT INTO partner_memberships(id,partner_id,program_id,status) VALUES($1,$2,$3,'active')",[uuid(23),uuid(12),program]);
    await run("INSERT INTO partner_links(membership_id,program_id,slug,code) VALUES($1,$2,'parceiro-c',$3)",[uuid(23),program,"d".repeat(24)]);
    assert.equal((await approve(23,30,43)).ok,true); // separate organization, same administrator
    assert.equal(partnerSnapshot.parse((await get(30,40)).d).slug,"parceiro-a");
    assert.equal(partnerSnapshot.parse((await get(30,43)).d).slug,"parceiro-c");
    assert.equal((await request(31,41)).ok,true);
    assert.equal((await approve(20,31)).ok,false);
    assert.equal((await approve(21,31)).ok,true);
    assert.equal(partnerSnapshot.parse((await get(31)).d).slug,"parceiro-b");
    const appJson = (await one("SELECT to_jsonb(a) d FROM monitoria_partner_applications a WHERE monitoria_user=$1 AND organization_id=$2",[uuid(30),uuid(40)])).d;
    assert.equal(partnerApplication.parse(appJson).status,"approved");
    assert.equal((await get(32)).d,null);
    assert.equal((await request(32,42)).ok,true);
    assert.equal((await one("SELECT monitoria_decline_partner_application($1,$2,$3) ok",[uuid(32),uuid(42),uuid(99)])).ok,true);
    assert.equal((await approve(20,32)).ok,false);
    assert.equal((await request(32,42)).ok,false);
    assert.equal((await one("SELECT monitoria_partner_link('parceiro-a') code")).code,codeA);
    assert.equal((await capture(codeA,50,30)).id,null); // self
    assert.equal((await capture(codeA,40,33)).id,null); // same organization
    assert.equal((await capture(otherCode,50,33)).id,null); // another product
    const ref = (await capture(codeA,50,33)).id;
    assert.ok(ref);
    assert.equal((await capture(codeB,50,33)).id,null); // cross-partner conflict, never ACK
    assert.equal((await capture(codeA,50,33)).id,ref); // exact replay
    assert.equal((await capture(codeA,50,34)).id,null); // different owner
    assert.equal((await capture(codeA,50,33,"99999999")).id,null); // different verified identity
    assert.equal((await capture(codeA,51,34,"12345678")).id,null); // same legal company / other account and UUID
    assert.equal((await capture(codeB,51,34,"00000050")).id,null); // duplicate legal business across links
    assert.equal((await capture(codeB,51,34,"11111111")).id,null); // self via branch root
    assert.equal((await one("SELECT count(*)::int n FROM monitoria_partner_referral_identities")).n,1);
    const scope=(user:number,org:number)=>run("SELECT * FROM monitoria_partner_metric_scope($1,$2)",[uuid(user),uuid(org)]);
    assert.deepEqual(await scope(30,40),[{organization_id:uuid(50),referral_id:ref}]);
    assert.deepEqual(await scope(30,43),[]);
    assert.deepEqual(await scope(31,41),[]);
    assert.equal((await get(30)).d.referred,1);
    assert.equal((await get(31)).d.referred,0);
    assert.equal((await get(30)).d.referrals.length,1);
    assert.equal((await get(30,43)).d.referrals.length,0);
    assert.equal((await get(31)).d.referrals.length,0);
    assert.deepEqual(Object.keys((await get(30)).d.referrals[0]).sort(),["referredAt","status"]);
    const agreement = (rate: number,date: string) => run("SELECT monitoria_set_partner_agreement($1,$2,$3,$4,'Condição individual aprovada')",[uuid(20),uuid(99),rate,date]);
    await assert.rejects(agreement(4001,"2099-01-01"));
    await assert.rejects(agreement(500,"2000-01-01"));
    const today = (await one("SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date::text d")).d;
    await agreement(500,today);
    const receipt = (line: number,type: string, cents: number) => one("SELECT monitoria_record_partner_receipt($1,$2,$3,clock_timestamp(),$4,$5) ok",[uuid(line),uuid(91),ref,type,cents]);
    assert.equal((await receipt(70,"recurring",3990)).ok,false); // not confirmed
    await run("UPDATE partner_referrals SET status='converted',converted_at=now() WHERE id=$1",[ref]); // synthetic confirmation only
    assert.equal((await receipt(70,"recurring",3990)).ok,true);
    assert.equal((await receipt(70,"recurring",3990)).ok,false);
    assert.equal((await receipt(71,"guided_installation",29990)).ok,false); // no execution evidence; 100% blocked
    await run("SELECT monitoria_record_partner_refund($1,$2,1000)",[uuid(80),uuid(70)]);
    assert.equal(partnerSnapshot.parse((await get(30)).d).balances.pending,150);
    assert.equal(partnerSnapshot.parse((await get(30,43)).d).balances.pending,0);
    assert.equal((await get(31)).d.balances.pending,0);
    const adminList = ((await one("SELECT monitoria_partner_admin_list() d")).d as unknown[]).map(value=>adminMembership.parse(value));
    assert.equal(adminList.find(m=>m.membershipId===uuid(20))?.balances.pending,150);
    assert.equal(adminList.find(m=>m.membershipId===uuid(21))?.balances.pending,0);
    await run("UPDATE monitoria_partner_payment_entries SET state='available' WHERE receipt_line_id=$1",[uuid(70)]);
    await run("SELECT monitoria_confirm_partner_payout($1,$2)",[uuid(70),uuid(81)]);
    await run("SELECT monitoria_record_partner_refund($1,$2,2990)",[uuid(82),uuid(70)]);
    assert.equal((await get(30)).d.balances.refundDebits,150);
    await run("SELECT partner_set_membership_status($1,'paused')",[uuid(20)]);
    assert.equal((await get(30)).d,null);
    assert.equal((await one("SELECT monitoria_partner_link('parceiro-a') code")).code,null);
    assert.equal((await capture(codeA,50,33)).id,ref); // committed before lost acknowledgement and pause
    assert.equal((await capture(otherCode,50,33)).id,null); // no cross-product lookup
    assert.equal((await capture(codeA,51,33)).id,null); // no new referral while paused
    assert.equal((await capture(codeB,50,33)).id,null); // mismatched replay even when prior link paused
  } finally { await db.close(); }
});
