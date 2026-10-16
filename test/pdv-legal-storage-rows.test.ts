import assert from "node:assert/strict";
import test from "node:test";
import { normalizePdvLegalSale } from "../src/pdv-legal/contract";
import { preparePdvAuditStorageRows } from "../src/pdv-legal/storage-rows";
import { compareCheckout } from "../src/pdv-legal/reconciliation";

const org="00000000-0000-4000-8000-000000000001";
const paid={
  vendaId:43,lojaId:37651,terminalId:2,
  dtAbertura:"2026-10-15T09:02:00-03:00",
  dtRecebimento:"2026-10-15T09:03:14-03:00",
  valorTotal:15.5,formaPgtos:[{forma:"PIX",numCartao:"SECRET_CARD"}],
  cliente:{nome:"SECRET_PERSON",documento:"SECRET_CPF"},
  itens:[{quantidade:1,codRef:"789",codProduto:"123",isCancelado:false,dtMovimento:"2026-10-15T09:02:10-03:00"}],
};
test("mapper salva somente whitelist sem DTO fiscal, cartão ou cliente",()=>{
  const rows=preparePdvAuditStorageRows(org,normalizePdvLegalSale(paid));
  assert.deepEqual(Object.keys(rows).sort(),["items","sale"]);
  assert.equal(rows.items.length,1);
  assert.equal(rows.sale.organization_id,org);
  assert.equal(rows.sale.branch_code,"37651");
  assert.equal(rows.sale.received_at,"2026-10-15T12:03:14.000Z");
  assert.equal(rows.items[0]?.moved_at,"2026-10-15T12:02:10.000Z");
  assert.doesNotMatch(JSON.stringify(rows),/SECRET_CARD|SECRET_PERSON|SECRET_CPF|numCartao|cliente/);
});
test("hora local sem timezone proíbe inserção até calibrar relógios",()=>{
  const sale=normalizePdvLegalSale({...paid,dtRecebimento:"2026-10-15T09:03:14"});
  assert.throws(()=>preparePdvAuditStorageRows(org,sale),/timezone_required/);
});
test("quantidade em peso não gera divergência automática de unidades",()=>{
  const sale=normalizePdvLegalSale({...paid,itens:[{quantidade:0.5,codRef:"789",isCancelado:false}]});
  const visual={branchId:"37651",terminalId:"2",observedUnits:1,countConfidence:0.99,
    startedAt:"2026-10-15T09:02:00-03:00",endedAt:"2026-10-15T09:03:00-03:00",clockOffsetSeconds:0};
  assert.deepEqual(compareCheckout(visual,[sale]),{status:"inconclusive",reason:"quantity_semantics"});
});
