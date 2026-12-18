import test from "node:test";
import assert from "node:assert/strict";
import {oniiClosedArchiveDays,oniiDayWindow,validOniiDay} from "../src/pdv/onii-daily-archive";
test("Onii recovery only admits closed Sao Paulo days in the rolling archive and after authorization",()=>{
 const midnight=Date.parse("2026-12-19T03:00:00Z");
 assert.deepEqual(oniiClosedArchiveDays("2026-12-18",midnight-1),[]);
 assert.deepEqual(oniiClosedArchiveDays("2026-12-18",midnight),["2026-12-18"]);
 assert.deepEqual(oniiClosedArchiveDays("2026-12-18",Date.parse("2026-12-24T16:00:00Z")),["2026-12-21","2026-12-22","2026-12-23"]);
 assert.deepEqual(oniiDayWindow("2026-12-31"),{start:"2026-12-31T03:00:00.000Z",end:"2027-01-01T03:00:00.000Z"});
 assert.equal(validOniiDay("2026-02-30"),false);
 assert.equal(validOniiDay("2028-02-29"),true);
 assert.deepEqual(oniiClosedArchiveDays("invalid",midnight),[]);
});
