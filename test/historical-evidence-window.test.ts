import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {historicalClipDeadline,evidenceSignatureLifetime} from "../src/lib/historical-evidence-window";
const end=Date.parse("2026-12-20T19:26:17.003Z"),start=end-3*86400_000,now=end+86400_000,until=end+7*86400_000;
const iso=(n:number)=>new Date(n).toISOString();
const window={period_start:iso(start),capture_end:iso(end),view_until:iso(until),plan_code:"intensive",trial_id:null};
const clip={requested_start_at:iso(start+1000),requested_end_at:iso(start+2000),ready_at:iso(start+3000),expires_at:iso(until+1000)};
test("only ready receipts within the original capture period, before the seven-day boundary",()=>{
 assert.equal(historicalClipDeadline(window,clip,iso(start+1500),now),until);
 assert.equal(historicalClipDeadline(window,clip,iso(start+1500),until),null);
 assert.equal(historicalClipDeadline(window,clip,iso(start-1),now),null);
 assert.equal(historicalClipDeadline(window,{...clip,requested_start_at:iso(start-1)},iso(start+1500),now),null);
 assert.equal(historicalClipDeadline(window,{...clip,requested_end_at:iso(end+1)},iso(start+1500),now),null);
 assert.equal(historicalClipDeadline(window,{...clip,ready_at:null},iso(start+1500),now),null);
 assert.equal(historicalClipDeadline(window,{...clip,ready_at:iso(end+1)},iso(start+1500),now),null);
 assert.equal(historicalClipDeadline(window,{...clip,expires_at:iso(now)},iso(start+1500),now),null);
 assert.equal(historicalClipDeadline({...window,plan_code:"standard"},clip,iso(start+1500),now),null);
 assert.equal(historicalClipDeadline(null,clip,iso(start+1500),now),null);
});
test("signed TTL never exceeds the original expiry or the exploration deadline",()=>{
 assert.equal(evidenceSignatureLifetime(until,1800,now),1800);
 assert.equal(evidenceSignatureLifetime(until,300,until-2500),2);
 assert.equal(evidenceSignatureLifetime(until,300,until-999),null);
 assert.equal(evidenceSignatureLifetime(until,300,until),null);
});
test("capture path cannot ask for historical grants and only the two authenticated readers use it",()=>{
 const q=readFileSync(new URL("../src/pdv/local-receipt-clip-queue.ts",import.meta.url),"utf8");
 assert.match(q,/loadLocalPdvGrants\(admin,scope,now,false\)/);
 assert.match(q,/readHistorical&&rights\.data\.monitoring_allowed===false/);
 for(const path of ["app/api/pdv/sale-clips/[clipId]/route.ts","app/api/pdv/sale-clips/[clipId]/frame/route.ts"]){
  const s=readFileSync(new URL("../"+path,import.meta.url),"utf8");
  assert.match(s,/getAuthenticatedUser/);
  assert.match(s,/getCurrentOrganization/);
  assert.match(s,/\.eq\("organization_id",org\.id\)\.eq\("status","ready"\)/);
  assert.match(s,/authorizeLocalPdvClipForRead/);
  assert.match(s,/evidenceSignatureLifetime\(deadline,/);
 }
});
