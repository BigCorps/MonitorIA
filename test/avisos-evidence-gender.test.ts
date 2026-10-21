import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(p:string)=>readFileSync(p,"utf8");
test("recibo de WhatsApp com vários eventos oferece cartões com câmera, horário, descrição e acesso individual",()=>{
 const s=read("app/avisos/e/[id]/page.tsx");
 assert.match(s,/if\(events.length===1\) redirect/);
 assert.match(s,/aviso_evidence_receipt/);
 assert.match(s,/aviso_select_organization/);
 assert.match(s,/getEventDetail\(actor.organizationId, eventId\)/);
 assert.match(s,/event.cameraName/);
 assert.match(s,/event.startedAt/);
 assert.match(s,/event.headline/);
 assert.match(s,/Ver acontecimento e evidências/);
 assert.doesNotMatch(s,/Abrir acontecimento autorizado/);
 assert.doesNotMatch(s,/createAdminClient|createSignedUrl|\.storage\./);
 const css=read("app/avisos/e/[id]/evidence-receipt.module.css");
 assert.match(css,/data-variant="vip"/);
 assert.match(css,/@media\(max-width:600px\)/);
});
test("AGENTS e slogan canônico fixam o gênero feminino para a MonitorIA",()=>{
 const agents=read("AGENTS.md"), config=read("src/lib/app-config.ts");
 assert.match(agents,/\*\*a MonitorIA\*\*/);
 assert.match(agents,/monitoria_aviso_operacional_v1/);
 assert.match(config,/second: "a MonitorIA lembra!"/);
});
