import test from "node:test";
import assert from "node:assert/strict";
import {hasMarketFiscalCoverage,marketAccessPeriod} from "../src/lib/dreams-market-journey-policy";
const iso=(n:number)=>new Date(Date.UTC(2026,11,15,0,n)).toISOString();
test("requires union of committed windows and delay; gaps do not imply no purchase",()=>{
 const w=[{window_from:iso(0),window_to:iso(6)},{window_from:iso(5),window_to:iso(10)}];
 assert.equal(hasMarketFiscalCoverage(w,iso(1),iso(9),Date.parse(iso(14))),true);
 assert.equal(hasMarketFiscalCoverage(w,iso(1),iso(9),Date.parse(iso(13))),false);
 assert.equal(hasMarketFiscalCoverage([w[0]!,{window_from:iso(7),window_to:iso(10)}],iso(1),iso(9),Date.parse(iso(14))),false);
});
test("only access tags qualified by backend constitute an observed round trip",()=>{
 const entry={started_at:iso(1),ended_at:iso(2),tags:["market_access_entry_observed"]};
 const exit={started_at:iso(4),ended_at:iso(5),tags:["market_access_exit_observed"]};
 assert.equal(marketAccessPeriod([entry,exit],1),"possible_session_roundtrip");
 assert.equal(marketAccessPeriod([entry,exit],2),"unconfirmed");
 assert.equal(marketAccessPeriod([entry],1),"unconfirmed");
 assert.equal(marketAccessPeriod([{...entry,tags:["market_access_roundtrip_observed"]}],1),"same_event_roundtrip");
});
