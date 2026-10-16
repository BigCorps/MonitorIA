import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {avisosBalanceDisplay} from "../src/avisos/balance-display";

test("legacy unlimited Pesquisa IA is never presented as unlimited SMS/WhatsApp credit",()=>{
 const access=avisosBalanceDisplay({available:true,unlimited:true,remaining:null});
 assert.equal(access.value,"Em homologação");
 assert.match(access.detail,/não libera SMS ou WhatsApp gratuitos ou ilimitados/);
 assert.doesNotMatch(access.value,/sem limite|ilimitado/i);
});
test("finite shared credits and unavailable balance remain truthful",()=>{
 assert.deepEqual(avisosBalanceDisplay({available:true,unlimited:false,remaining:2500}),{
  label:"Créditos disponíveis",value:"2.500",
  detail:"Saldo compartilhado com a Pesquisa IA. Futuramente, SMS e WhatsApp usarão 1 crédito por mensagem aceita pelo serviço.",
 });
 assert.equal(avisosBalanceDisplay({available:false,unlimited:false,remaining:0}).value,"Indisponível");
 assert.equal(avisosBalanceDisplay({available:true,unlimited:false,remaining:null}).value,"Indisponível");
});
test("Avisos overview never equates dispatch records with successfully delivered notifications",()=>{
 const page=readFileSync("app/dashboard/avisos/page.tsx","utf8");
 assert.ok(page.includes("avisosBalanceDisplay(workspace.balance)"));
 assert.ok(page.includes("Registros de avisos"));
 assert.ok(page.includes("nem todos representam entregas"));
 assert.ok(!page.includes('?"Sem limite"'));
});
test("Missing native Push subscription is pending without prompting to clear cookies",()=>{
 const panel=readFileSync("app/dashboard/avisos/push-panel.tsx","utf8");
 assert.ok(panel.includes("assinatura Push válida"));
 assert.ok(panel.includes("A ativação permanece pendente"));
 assert.ok(panel.includes("não é necessário apagar cookies"));
 assert.ok(!panel.includes("Aguarde alguns segundos e tente concluir novamente."));
});
