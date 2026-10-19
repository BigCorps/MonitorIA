import assert from "node:assert/strict";
import test from "node:test";
import { preparePdvLegalBatch, type PdvBatchSource, type PdvSaleReference } from "../src/pdv-legal/sync-batch";
import type { SyncWindow } from "../src/pdv-legal/sync-plan";

const window:SyncWindow = {
  from:"2026-10-15T10:00:00.000Z",
  to:"2026-10-15T11:00:00.000Z",
  recheck:true,
};
const sale=(ref:PdvSaleReference) => ({
  vendaId:ref.vendaId, lojaId:ref.branchId, terminalId:ref.terminalId,
  valorTotal:20, formaPgtos:[{numCartao:"SENSITIVE_CARD",cliente:"SENSITIVE_PERSON"}],
  cliente:{nome:"SENSITIVE_PERSON"},
  itens:[{codProduto:"8",codRef:"789",quantidade:1,isCancelado:false,dtMovimento:"2026-10-15T08:30:01-03:00"}],
});

test("batch de paginação retorna apenas dados mínimos normalizados, com dedup por cupom", async()=>{
  const first={vendaId:"1",terminalId:"9",branchId:"37651"};
  const second={vendaId:"2",terminalId:"9",branchId:"37651"};
  let calls=0, permissions=0;
  const source:PdvBatchSource = {
    async beforeRequest(){ permissions++; },
    async list(_w,_b,cursor) {
      calls++;
      return cursor===null
        ? {references:[first,first],nextCursor:"p2"}
        : {references:[second],nextCursor:null};
    },
    async details(ref){calls++;return sale(ref);}
  };
  const batch=await preparePdvLegalBatch({organizationId:"org",branchId:"37651",window,source});
  assert.equal(batch.pages,2);
  assert.equal(batch.sales.length,2);
  assert.equal(batch.requestCount,4);
  assert.equal(permissions,calls);
  assert.doesNotMatch(JSON.stringify(batch),/SENSITIVE_CARD|SENSITIVE_PERSON|numCartao|cliente/);
});
test("batch falha fechado se fornecedor devolver outra filial",async()=>{
  const source:PdvBatchSource={
    async beforeRequest(){},
    async list(){return {references:[{vendaId:"1",terminalId:"9",branchId:"99999"}],nextCursor:null};},
    async details(){throw Error("should not fetch");},
  };
  await assert.rejects(()=>preparePdvLegalBatch({organizationId:"org",branchId:"37651",window,source}),/branch_or_key/);
});
test("batch falha fechado se detalhes não coincidirem com cupom/terminal",async()=>{
  const ref={vendaId:"1",terminalId:"9",branchId:"37651"};
  const source:PdvBatchSource={
    async beforeRequest(){},
    async list(){return {references:[ref],nextCursor:null};},
    async details(){return sale({...ref,terminalId:"10"});},
  };
  await assert.rejects(()=>preparePdvLegalBatch({organizationId:"org",branchId:"37651",window,source}),/detail_mismatch/);
});
test("cursor em loop, página excedente ou falha de quota impedem checkpoint",async()=>{
  const source:PdvBatchSource={
    async beforeRequest(){},
    async list(){return {references:[],nextCursor:"loop"};},
    async details(){throw Error("never");},
  };
  await assert.rejects(()=>preparePdvLegalBatch({organizationId:"org",branchId:"37651",window,source}),/cursor_loop/);
  const sourceBlocked:PdvBatchSource={...source,async beforeRequest(){throw Error("no_global_budget");}};
  await assert.rejects(()=>preparePdvLegalBatch({organizationId:"org",branchId:"37651",window,source:sourceBlocked}),/no_global_budget/);
});
test("sem autorização, nenhum detalhe pode ser requisitado",async()=>{
  let details=0;
  const ref={vendaId:"1",terminalId:"9",branchId:"37651"};
  let gates=0;
  const source:PdvBatchSource={
    async beforeRequest(){gates++;if(gates===2)throw Error("no_token_budget");},
    async list(){return {references:[ref],nextCursor:null};},
    async details(){details++;return sale(ref);},
  };
  await assert.rejects(()=>preparePdvLegalBatch({organizationId:"org",branchId:"37651",window,source}),/no_token_budget/);
  assert.equal(details,0);
});
