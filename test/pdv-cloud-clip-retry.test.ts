import test from "node:test";
import assert from "node:assert/strict";
import {PDV_CLOUD_CLIP_ATTEMPTS,PDV_NORMAL_CLIP_ATTEMPTS,pdvCloudClipCanRetry,pdvCloudClipRetryDelayMs,pdvClipRetryDelayMs} from "../src/pdv-legal/sale-clip-recovery";
import {PDV_SALE_CLIP_SOURCE_WINDOW_MS} from "../src/pdv-legal/sale-clip-plan";
const start=Date.parse("2026-12-11T20:21:50Z"),iso=new Date(start).toISOString();
test("cloud retries the fifth failure before the source expires",()=>{
 const now=Date.parse("2026-12-11T20:42:48Z");
 assert.equal(PDV_NORMAL_CLIP_ATTEMPTS,5);
 assert.equal(PDV_CLOUD_CLIP_ATTEMPTS,8);
 assert.equal(pdvCloudClipCanRetry(5,iso,now,PDV_SALE_CLIP_SOURCE_WINDOW_MS,"pdv_sale_capture_failed"),true);
 assert.equal(pdvCloudClipRetryDelayMs(5),90000);
 assert.equal(pdvClipRetryDelayMs(5),480000);
});
test("cloud retry does not cross source deadline or retry revoked cameras",()=>{
 const now=start+34*60000;
 assert.equal(pdvCloudClipCanRetry(5,iso,now,PDV_SALE_CLIP_SOURCE_WINDOW_MS,"pdv_sale_capture_failed"),false);
 assert.equal(pdvCloudClipCanRetry(8,iso,start+5000,PDV_SALE_CLIP_SOURCE_WINDOW_MS,"pdv_sale_capture_failed"),false);
 assert.equal(pdvCloudClipCanRetry(1,iso,start+5000,PDV_SALE_CLIP_SOURCE_WINDOW_MS,"pdv_sale_camera_revoked"),false);
 assert.equal(pdvCloudClipCanRetry(1,"invalid",start,PDV_SALE_CLIP_SOURCE_WINDOW_MS,"lease_expired"),false);
});
