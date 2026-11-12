import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

const read=(name:string)=>readFile(new URL("../"+name,import.meta.url),"utf8");

test("dedicated PDV camera displays sale with evidence instead of split technical panel",async()=>{
 const page=await read("app/dashboard/events/page.tsx");
 const panel=await read("app/dashboard/events/pdv-temporal-panel.tsx");
 const css=await read("app/dashboard/events/pdv-temporal-panel.module.css");
 assert.ok(page.indexOf("<EventList")>=0);
 assert.doesNotMatch(page,/<PdvTemporalPanel/);
 assert.match(page,/loadPdvSaleVisualEvidence/);
 assert.match(page,/visibleCameraRows/);
 const list=await read("app/dashboard/events/event-list.tsx");
 assert.match(list,/PdvSaleThumbnail/);
 assert.match(list,/pdvVisual\.get\(item\.sale\.key\)/);
 assert.match(page,/Cada venda reúne os dados do caixa e as imagens registradas/);
 assert.match(panel,/<details className=\{styles.panel\}/);
 assert.match(panel,/<summary className=\{styles.summary\}/);
 assert.doesNotMatch(panel,/<section className="dashboard-panel">/,"unstyled paragraphs must not return");
 assert.match(css,/\.panel\s*\{/);
 assert.match(css,/@media \(max-width: 680px\)/);
});

test("pilot display distinguishes queue, failed, and processed outcomes without certifying sales",async()=>{
 const component=await read("app/dashboard/events/pdv-temporal-panel.tsx");
 const loader=await read("src/pdv-legal/current-temporal-dashboard.ts");
 assert.match(component,/pending:"Aguardando análise"/);
 assert.match(component,/leased:"Em processamento"/);
 assert.match(component,/exhausted:"Falha na análise/);
 assert.match(component,/não são vendas comprovadas/);
 assert.match(component,/costUsd!==null/,"only show provider cost after it has been reported");
 assert.match(component,/card\.evidenceIds\.length>0/,"do not offer unavailable images");
 assert.match(component,/formatReceived\(card.receivedAt,timeZone\)/);
 assert.match(loader,/receivedAt:row\.created_at/,"server receipt is the displayed timestamp");
 assert.match(loader,/\.limit\(5\)/,"pilot list remains bounded");
});

test("fiscal sale uses the same full-card link and horizontal thumbnail pattern as standard events",async()=>{
 const list=await read("app/dashboard/events/event-list.tsx");
 const styles=await read("app/dashboard/events/events.module.css");
 const saleSection=list.split("function SaleCard(")[1]?.split("export function EventList(")[0];
 assert.ok(saleSection,"PDV sale card must exist");
 assert.match(saleSection,/<Link href=\{href\} prefetch=\{false\} className=\{styles\.card\}/);
 assert.match(saleSection,/<PdvSaleThumbnail src=/);
 assert.doesNotMatch(saleSection,/<article|className=\{styles\.saleDetails\}|Ver venda, imagens e análise/);
 assert.doesNotMatch(saleSection,/As imagens da câmera para este horário ainda não estão disponíveis\.<\/p>/);
 assert.match(styles,/\.card\s*\{[^}]*grid-template-columns:\s*224px 1fr/s);
 assert.match(styles,/\.thumbnail\s*\{[^}]*min-height:\s*156px/s);
 assert.doesNotMatch(styles,/\.saleDetails\s*\{/);
});
