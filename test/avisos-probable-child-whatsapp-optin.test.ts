import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AvisoRuleInput } from "../src/avisos/rule-catalog";
import { MonitoriaNotificationSchema, templateVariables } from "../src/avisos/gateway-notification-contract";

const sql=readFileSync("supabase/migrations/20261112155000_aviso_child_whatsapp_verified_optin.sql","utf8");

const base={
  name:"Possível criança — posto1",
  alertCode:"probable_child",
  cameraId:"c927eeda-ba4f-4ab7-9a60-d5a96f73227a",
  cooldownMinutes:0,
  dailyLimit:0,
  monthlyCreditLimit:0
};
test("probable-child WhatsApp is allowed and SMS remains forbidden",()=>{
 assert.ok(AvisoRuleInput.safeParse({...base,channel:"push"}).success);
 assert.ok(AvisoRuleInput.safeParse({...base,channel:"whatsapp"}).success);
 assert.equal(AvisoRuleInput.safeParse({...base,channel:"sms"}).success,false);
 assert.match(sql,/channel IN \('push', 'whatsapp'\)/);
 assert.match(sql,/p_channel='sms'/);
 assert.match(sql,/r.channel IN \('push','whatsapp'\)/);
});
test("migration keeps opt-in and delivery safeguards; no direct sender or bulk backfill",()=>{
 assert.match(sql,/BEGIN;/);
 assert.match(sql,/COMMIT;/);
 assert.match(sql,/guard_mismatch/);
 assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE)\s+(?:INTO\s+|FROM\s+)?public\.aviso_(?:rules|recipient_consents|dispatches)/i);
 assert.doesNotMatch(sql,/\bGRANT\s+ALL\b/i);
 assert.doesNotMatch(sql,/\bALTER\s+TABLE\s+public\.aviso_organization_limits/i);
 const page=readFileSync("app/dashboard/avisos/page.tsx","utf8");
 assert.match(page,/A classificação é aproximada e exige revisão humana/);
 const source=readFileSync("supabase/migrations/20261019123023_aviso_closure_and_probable_child.sql","utf8");
 assert.match(source,/age\.confidence BETWEEN 0\.60 AND 1/);
 assert.match(source,/person->>'apparentAgeGroup'='child'/);
 assert.doesNotMatch(source,/where e\.analyzed_payload->'tags' \? 'probable_child'/i);
});
test("WhatsApp utility template refers to a probable classification without private photo",()=>{
 const fixture=JSON.parse(readFileSync("test/fixtures/monitoria-avisos-v1.json","utf8")).message;
 const payload=MonitoriaNotificationSchema.parse({...fixture,cameraId:"c927eeda-ba4f-4ab7-9a60-d5a96f73227a",channel:"whatsapp",alertCode:"probable_child"});
 const values=templateVariables(payload);
 assert.equal(values.body[0],"Provável criança identificada");
 assert.equal(values.body[1],"Câmera monitorada");
 assert.equal(values.body.length,3);
});
