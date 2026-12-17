import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { register } from "node:module";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales";
register(new URL("./support/server-only-conditions.mjs", import.meta.url));
const { selectAdjacentPdvSales, pdvSaleDetailHref } = await import("../src/pdv-legal/sale-adjacent-navigation");

const make=(id:string,minute:number,cameraId="cam-a"):PdvMonitoringSale=>({
 key:`org:branch:terminal:${id}`,
 cameraId,cameraName:"Caixa",branchCode:"37766",terminalId:"T1",
 receivedAt:new Date(Date.parse("2026-11-12T15:00:00Z")+minute*60_000).toISOString(),
 openedAt:null,registeredUnits:2,cancelledUnits:0,totalAmount:8,
 hasItemCancellation:false,
});

test("previous and next are chronological, camera-scoped and never point to self",()=>{
 const current=make("current",10),old=make("older",9),old2=make("oldest",1);
 const next=make("newer",11),last=make("latest",15),foreign=make("other",10,"cam-other");
 const selected=selectAdjacentPdvSales(current,[foreign,old2,current,old],[last,foreign,current,next]);
 assert.equal(selected.previous?.key,old.key);
 assert.equal(selected.next?.key,next.key);
 assert.deepEqual(selectAdjacentPdvSales(current,[foreign,current],[foreign,current]),
   {previous:null,next:null});
 assert.ok(pdvSaleDetailHref(next).startsWith("/dashboard/events/pdv-sale?key="));
 assert.ok(pdvSaleDetailHref(next).includes("at="));
});

test("same-second fiscal receipts can be navigated by stable key",()=>{
 const current=make("b",10),first=make("a",10),last=make("c",10);
 const result=selectAdjacentPdvSales(current,[first,current],[last,current]);
 assert.equal(result.previous?.key,first.key);
 assert.equal(result.next?.key,last.key);
});

test("sale page always renders images, video and complete AI interpretation",()=>{
 const page=readFileSync("app/dashboard/events/pdv-sale/page.tsx","utf8");
 assert.match(page,/<section className=\{styles\.panel\} aria-label="Registros visuais da venda">/);
 assert.doesNotMatch(page,/<details className=\{styles\.panel\} aria-label="Registros visuais da venda"/);
 assert.match(page,/<PdvSaleMedia images=\{images\} videos=\{videos\}/);
 assert.match(page,/<h4>Explicação detalhada da IA<\/h4>/);
 assert.match(page,/<h4>Movimentos identificados \(\{visual\.movements\.length\}\)<\/h4>/);
 assert.doesNotMatch(page,/<summary>Ver explicação detalhada da IA<\/summary>/);
 assert.match(page,/<SaleNavigationBar navigation=\{navigation\} context=\{context\}\/>/);
 assert.match(page,/Acontecimento anterior/);
 assert.match(page,/Próximo acontecimento/);
});

test("adjacent-sale queries reuse authorized PDV loader and Dreams Food visibility floor",()=>{
 const nav=readFileSync("src/pdv-legal/sale-adjacent-navigation.ts","utf8");
 const loader=readFileSync("src/pdv-legal/monitoring-sales.ts","utf8");
 assert.match(nav,/selectedCameraIds:\[current\.cameraId\]/);
 assert.match(nav,/sortDirection:"ascending"/);
 assert.match(nav,/sortDirection:"descending"/);
 assert.match(nav,/MAX_WINDOW_MS=31\*DAY_MS/);
 assert.match(loader,/from\("pdv_customer_visibility_floors"\)/);
 assert.match(loader,/\.gte\("opened_at",visibleFrom\)/);
 assert.match(loader,/isAuthorizedPdvTerminal\(/);
 assert.match(loader,/activeEntitlements\.has\(/);
 assert.match(loader,/sortDirection==="ascending"/);
});
