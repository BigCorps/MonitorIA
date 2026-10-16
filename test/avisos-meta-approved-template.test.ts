import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const contract=readFileSync("src/avisos/gateway-notification-contract.ts","utf8");
const page=readFileSync("app/avisos/e/[id]/page.tsx","utf8");
test("mirrored Meta Utility content follows the approved live template exactly",()=>{
 for(const part of ["monitoria_aviso_operacional_v1",
 "O MonitorIA identificou um acontecimento correspondente ao aviso que você configurou.",
 "*Aviso:* {{1}}","*Câmera:* {{2}}","*Data e horário:* {{3}}",
 "Toque no botão abaixo para consultar o acontecimento e as evidências disponíveis no seu painel.",
 "buttonSuffix:payload.evidenceReceiptId"])assert.ok(contract.includes(part),part);
 assert.doesNotMatch(contract,/MONITORIA_TEMPLATE_BODY='MonitorIA: \{\{1\}\}/);
});
test("illustrative QA receipt is never mislabeled as authentic evidence or opened without login",()=>{
 const authIndex=page.indexOf("actor = await requirePushActor()");
 const demoIndex=page.indexOf('id==="00000000-0000-4000-8000-000000000000"');
 const rpcIndex=page.indexOf('supabase.rpc("aviso_evidence_receipt"');
 assert.ok(authIndex>=0 && authIndex<demoIndex && demoIndex<rpcIndex);
 assert.ok(page.includes("Nenhuma ocorrência real ou gravação está associada ao teste."));
 assert.ok(page.includes('notFound()'));
});
