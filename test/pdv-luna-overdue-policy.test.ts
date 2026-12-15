import {test} from "node:test";
import assert from "node:assert/strict";
import {isOverdue,allPartsOverdue,overdueCutoff,LUNA_WAIT_MS,DREAMS_FOODS_ORG,overdueLunaEnabled} from "../src/pdv-legal/luna-overdue-policy";
test("exact thirty minute boundary, no wall clock schedule",()=>{
 const now=Date.parse("2026-12-15T02:00:00Z");
 assert.equal(isOverdue(new Date(now-LUNA_WAIT_MS+1).toISOString(),now),false);
 assert.equal(isOverdue(overdueCutoff(now),now),true);
 assert.equal(isOverdue(null,now),false);
 assert.equal(isOverdue("invalid",now),false);
 assert.equal(allPartsOverdue([{ready_at:overdueCutoff(now)},{ready_at:new Date(now-1).toISOString()}],now),false);
 assert.equal(allPartsOverdue([{ready_at:overdueCutoff(now)},{ready_at:overdueCutoff(now)}],now),true);
});
test("explicit opt-in only Dreams Foods",()=>{
 const keys=["PDV_V4_LUNA_OVERDUE_ENABLED","PDV_LEGAL_CRON_ENABLED","OPENAI_API_KEY"] as const;
 const old=keys.map(k=>process.env[k]);
 try{process.env[keys[0]]="true";process.env[keys[1]]="true";process.env[keys[2]]="fixture";assert.equal(overdueLunaEnabled(DREAMS_FOODS_ORG),true);assert.equal(overdueLunaEnabled("other"),false);delete process.env[keys[0]];assert.equal(overdueLunaEnabled(DREAMS_FOODS_ORG),false);}
 finally{keys.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];});}
});

import {readFileSync} from "node:fs";
import {matchesPaidFiscalCount,requiresContextualReview} from "../src/pdv-legal/local-pdv-v4-policy";
test("overdue recovery preserves Qwen agreement and the existing paid permit",()=>{
 const fiscal={registeredUnits:3,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)};
 assert.equal(matchesPaidFiscalCount(fiscal,3),true);
 assert.equal(requiresContextualReview({fiscal,qwen:3,qwenLimited:true,luna:null,lunaLimited:true,simultaneous:null}),false);
 assert.equal(requiresContextualReview({fiscal,qwen:2,qwenLimited:false,luna:2,lunaLimited:false,simultaneous:2}),true);
 const route=readFileSync("src/pdv-legal/luna-overdue-runtime.ts","utf8");
 assert.match(route,/pdv_overdue_single_candidates_v1/);
 assert.match(route,/if\(matchesPaidFiscalCount\(receipt\.fiscal,qwen\)\)return "already_compatible"/);
 assert.match(route,/\.is\("report",null\)\.lte\("lease_until",/);
 assert.match(route,/reserve_pdv_local_luna/);
 assert.match(route,/\.eq\("status","reserved"\)/);
 const temporal=readFileSync("src/pdv-legal/temporal-runtime.ts","utf8");
 assert.match(temporal,/rpc\("pdv_temporal_next_work_v1"/);
 assert.match(temporal,/rpc\("pdv_legacy_multipart_live_v1"/);
});
