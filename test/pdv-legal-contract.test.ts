import assert from "node:assert/strict";
import test from "node:test";
import { normalizePdvLegalSale, pdvDate } from "../src/pdv-legal/contract";
import { buildPdvLegalReadUrl, pdvLegalReadVenda } from "../src/pdv-legal/read-client";
import { compareCheckout } from "../src/pdv-legal/reconciliation";

const paidWithCancellation = {
  vendaId: 99, lojaId: 37651, terminalId: 2,
  dtAbertura: "2026-10-15T09:02:00-03:00",
  dtRecebimento: "2026-10-15T09:03:11-03:00",
  dtEstorno: "0001-01-01T00:00:00",
  isCancelado: true, isEstornado: false,
  valorTotal: 18.50, valorCancelamento: 5,
  formaPgtos: [{ forma: "PIX", numCartao: "NUNCA_PERSISTIR" }],
  nomeCliente: "NUNCA_PERSISTIR",
  itens: [
    { codProduto: "7", codRef: "789000000", nomeProduto: "  Coxinha de frango  ", quantidade: 2, isCancelado: false, dtMovimento: "2026-10-15T09:02:24-03:00" },
    { codProduto: "8", codRef: "COD_INTERNO", quantidade: 1, isCancelado: true,
      dtMovimento: "2026-10-15T09:02:39-03:00", dtCancelamento: "2026-10-15T09:02:53-03:00", motivo: "" },
  ],
};
test("item cancelado mantém histórico e não cancela a venda inteira", () => {
  const sale = normalizePdvLegalSale(paidWithCancellation);
  assert.equal(sale.externalKey, "37651:2:99");
  assert.equal(sale.hasCancellation, true);
  assert.equal(sale.registeredUnits, 2);
  assert.equal(sale.cancelledUnits, 1);
  assert.equal(sale.items[1]?.cancelledAt, "2026-10-15T09:02:53-03:00");
  assert.equal(sale.items[1]?.reference, "COD_INTERNO");
  assert.equal(sale.items[0]?.productName,"Coxinha de frango");
  assert.equal(sale.items[1]?.productName,null);
  assert.equal(sale.reversedAt, null);
  assert.equal(sale.paymentRecorded, true);
  assert.doesNotMatch(JSON.stringify(sale), /NUNCA_PERSISTIR|numCartao|nomeCliente/);
});
test("zero total não comprova pagamento; sentinela de estorno vira null", () => {
  const sale = normalizePdvLegalSale({ ...paidWithCancellation, isCancelado: false, valorTotal: 0, formaPgtos: [] });
  assert.equal(sale.zeroTotalCandidate, true);
  assert.equal(sale.paymentRecorded, false);
  assert.equal(pdvDate("0001-01-01"), null);
});
test("sem itens carregados ou chave composta não é possível conciliar", () => {
  assert.throws(() => normalizePdvLegalSale({ vendaId: 1, terminalId: 2, lojaId: 3 }), /pdv_sale_items_not_loaded/);
  assert.throws(() => normalizePdvLegalSale({ ...paidWithCancellation, terminalId: null }), /pdv_sale_key_incomplete/);
});
test("cliente HTTP só aceita venda e origem fixa", () => {
  assert.equal(buildPdvLegalReadUrl("/v1/venda", { Filiais: "37651" }).origin, "https://api.pdvlegal.com.br");
  assert.throws(() => buildPdvLegalReadUrl("/v1/venda", {}), /pdv_branch_required/);
  assert.throws(() => buildPdvLegalReadUrl("/v1/venda", { Filiais:"37766", filial:"37651" }), /pdv_query_invalid/);
  for (const path of ["/v1/filial", "/v1/clientes", "/v1/fiscal", "/token", "//evil.test/v1/venda", "/v1/venda/../filial"]) {
    assert.throws(() => buildPdvLegalReadUrl(path, {}), /pdv_path_not_allowed/);
  }
});
test("requisição de venda é GET, headers mínimos e sem redirecionamento", async () => {
  let called = false;
  const fakeFetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    called = true;
    assert.equal(String(input), "https://api.pdvlegal.com.br/v1/venda?Filiais=37651");
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal((init?.headers as Record<string, string>).clientid, "TEST-ID");
    return new Response('{"result":[]}', { status: 200 });
  }) as typeof fetch;
  await pdvLegalReadVenda({ accessToken: "TEST-JWT", clientId: "TEST-ID" }, { Filiais: "37651" }, fakeFetch);
  assert.equal(called, true);
});
test("sem visibilidade, relógio errado ou vendas ambíguas não gera divergência", () => {
  const sale = normalizePdvLegalSale(paidWithCancellation);
  const v = { branchId: "37651", terminalId: "2", observedUnits: 3, countConfidence: 0.98,
    startedAt: "2026-10-15T09:02:10-03:00", endedAt: "2026-10-15T09:03:00-03:00", clockOffsetSeconds: 0 };
  assert.deepEqual(compareCheckout({ ...v, countConfidence: 0.3 }, [sale]), { status: "inconclusive", reason: "visibility" });
  assert.deepEqual(compareCheckout({ ...v, clockOffsetSeconds: NaN }, [sale]), { status: "inconclusive", reason: "clock" });
  assert.deepEqual(compareCheckout(v, [sale, sale]), { status: "inconclusive", reason: "ambiguous" });
  assert.deepEqual(compareCheckout(v, [sale]), { status: "review", saleKey: sale.externalKey, registeredUnits: 2, observedUnits: 3, difference: 1 });
  assert.equal(compareCheckout({ ...v, observedUnits: 2 }, [sale]).status, "matched");
});

test("venda sem pagamento ou com horário sem fuso não vira alerta", () => {
  const base = { branchId: "37651", terminalId: "2", observedUnits: 3, countConfidence: 0.98,
    startedAt: "2026-10-15T09:02:10-03:00", endedAt: "2026-10-15T09:03:00-03:00", clockOffsetSeconds: 0 };
  const notPaid = normalizePdvLegalSale({ ...paidWithCancellation, formaPgtos: [] });
  assert.deepEqual(compareCheckout(base, [notPaid]), { status: "inconclusive", reason: "sale_unfinished" });
  const noTimezone = normalizePdvLegalSale({ ...paidWithCancellation, dtAbertura: "2026-10-15T09:02:00" });
  assert.deepEqual(compareCheckout(base, [noTimezone]), { status: "inconclusive", reason: "clock" });
});

test("texto livre de cancelamento com PII não é retido",()=>{
  const sensitive = normalizePdvLegalSale({
    ...paidWithCancellation,
    itens:[{codProduto:"X",codRef:"Y",quantidade:1,isCancelado:true,
      dtMovimento:"2026-10-15T09:02:39-03:00",
      dtCancelamento:"2026-10-15T09:02:40-03:00",
      motivo:"Cliente SENSITIVE_PERSON CPF 000"}],
  });
  assert.equal(sensitive.items[0]?.cancellationReason,null);
  assert.doesNotMatch(JSON.stringify(sensitive),/SENSITIVE_PERSON|CPF/);
});

test("nome do cupom aceita texto e trunca sem dividir caracteres Unicode", () => {
  const normalizeName = (nomeProduto: unknown) => normalizePdvLegalSale({
    ...paidWithCancellation,
    itens: [{nomeProduto, quantidade: 1}],
  }).items[0]?.productName;
  assert.equal(normalizeName("  Café\n com  leite\u0000 "), "Café com leite");
  assert.equal(normalizeName("A".repeat(149) + "🍫B"), "A".repeat(149) + "🍫");
  assert.equal(normalizeName({name: "Café"}), null);
  assert.equal(normalizeName(" \t "), null);
});
