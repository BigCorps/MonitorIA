import test from "node:test";
import assert from "node:assert/strict";
import { signedAssetLifetimeSeconds, signedEvidenceLifetimeSeconds } from "../src/lib/storage-asset-retention";
test("ready evidence never receives a signed link after retention, including delayed cleanup",()=>{
  const now=Date.parse('2026-10-10T12:00:00Z');
  for(const expiry of ['2026-10-10T11:59:59Z','2026-10-10T12:00:00Z','invalid','2026-10-10T12:00:00.900Z'])
    assert.equal(signedAssetLifetimeSeconds(expiry,now),null);
  assert.equal(signedAssetLifetimeSeconds('2026-10-10T09:00:30-03:00',now),30);
  assert.equal(signedAssetLifetimeSeconds('2026-10-10T13:00:00Z',now),300);
  assert.equal(signedAssetLifetimeSeconds(null,now),300);
});
test("signed evidence obeys earliest asset/event deadline and recomputation time",()=>{
  const now=Date.parse('2026-10-10T12:00:00Z');
  assert.equal(signedEvidenceLifetimeSeconds('2026-10-10T13:00:00Z','2026-10-10T12:00:10Z',now),10);
  assert.equal(signedEvidenceLifetimeSeconds('2026-10-10T12:00:30Z',null,now),30);
  assert.equal(signedEvidenceLifetimeSeconds(null,'2026-10-10T12:00:10Z',now+5000),5);
  assert.equal(signedEvidenceLifetimeSeconds(null,'2026-10-10T12:00:10Z',now+10000),null);
  assert.equal(signedEvidenceLifetimeSeconds(null,'invalid',now),null);
});
