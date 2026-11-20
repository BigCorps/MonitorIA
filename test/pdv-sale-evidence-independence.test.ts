import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

test("receipt-led PDV media is independent from temporary AI lookups",async()=>{
 const src=await readFile(new URL("../src/pdv-legal/sale-visual-evidence.ts",import.meta.url),"utf8");
 const route=await readFile(new URL("../app/dashboard/events/event-list.tsx",import.meta.url),"utf8");
 assert.match(src,/const receiptMode=process\.env\.PDV_SALE_CLIPS_ENABLED==="true"/);
 const receipt=src.indexOf('const clips=await admin.from("pdv_sale_clips")');
 const temporal=src.indexOf('if(receiptMode){\n      \/\/ Only inspect visual sessions');
 assert.ok(receipt>=0&&temporal>receipt,
   "receipt media must be queried before temporary visual sessions");
 assert.match(src,/\.in\("session_id",chunk\)/,
   "AI sessions must be addressed by exact receipt clip UUID, not proximity");
 assert.match(src,/if\(!source.error&&source.data\)sourceRows.push\(\.\.\.source.data\)/,
   "a transient temporal error cannot suppress an available receipt video");
 assert.match(src,/const clips=receiptMode\?null:await admin.from\("clip_generation_requests"\)/,
   "dedicated PDV mode must not query unrelated camera-video assets");
 assert.match(src,/const displays=receiptMode\?exact:related/,
   "legacy temporal sessions must never be substituted for fiscal evidence");
 // A paid sale is first-class even when its fiscal MP4 / Luna analysis
 // has not arrived. Never replace the fiscal row with a generic event.
 assert.match(route,/const awaitingSales=pdvSales;/);
 assert.match(route,/kind==="sale"/);
 const sale=route.split("function SaleCard(")[1]?.split("export function EventList(")[0];
 assert.ok(sale);
 assert.match(sale,/visual\?\.status==="analyzed"&&visual.description\?visual.description:event.summary/);
 assert.match(sale,/visual\?\.status==="analyzed"&&visual.movements.length>0/);
 assert.match(sale,/<PdvSaleThumbnail src=\{visual\?\.image\?pdvSaleFrameHref\(visual.image\):null\}/);
});
