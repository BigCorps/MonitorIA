import test from "node:test";
import assert from "node:assert/strict";
import { signedAssetLifetimeSeconds } from "../src/lib/storage-asset-retention";
test("ready evidence never receives a signed link after retention, including delayed cleanup",()=>{
  const now=Date.parse('2026-10-10T12:00:00Z');
  for(const expiry of ['2026-10-10T11:59:59Z','2026-10-10T12:00:00Z','invalid','2026-10-10T12:00:00.900Z'])
    assert.equal(signedAssetLifetimeSeconds(expiry,now),null);
  assert.equal(signedAssetLifetimeSeconds('2026-10-10T09:00:30-03:00',now),30);
  assert.equal(signedAssetLifetimeSeconds('2026-10-10T13:00:00Z',now),300);
  assert.equal(signedAssetLifetimeSeconds(null,now),300);
});
