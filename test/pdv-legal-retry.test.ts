import assert from "node:assert/strict";
import test from "node:test";
import { pdvReadRetryDecision } from "../src/pdv-legal/retry-policy";
import { pdvLegalReadVenda } from "../src/pdv-legal/read-client";

test("429 e 5xx são classificados sem vazar detalhes do provedor", async () => {
  for (const [status,code] of [[429,"pdv_rate_limited"],[502,"pdv_provider_unavailable"],[403,"pdv_read_failed"]] as const) {
    const http = (async()=>new Response("Sensitive customer body", {status})) as typeof fetch;
    await assert.rejects(
      ()=>pdvLegalReadVenda({accessToken:"ABC",clientId:"client"}, {Filiais:"37766"},http),
      (e:unknown)=>e instanceof Error && e.message === code && !e.message.includes("Sensitive"));
  }
});
test("tentativas de leitura são limitadas e não confundem erro de autorização",()=>{
  assert.deepEqual(pdvReadRetryDecision({failure:"pdv_rate_limited",attempt:1}),{action:"retry",delayMs:4000});
  assert.deepEqual(pdvReadRetryDecision({failure:"pdv_provider_unavailable",attempt:2}),{action:"retry",delayMs:12000});
  assert.deepEqual(pdvReadRetryDecision({failure:"pdv_rate_limited",attempt:4}),{action:"stop"});
  assert.deepEqual(pdvReadRetryDecision({failure:"pdv_token_expired",attempt:1}),{action:"stop"});
  assert.deepEqual(pdvReadRetryDecision({failure:"pdv_read_failed",attempt:1}),{action:"stop"});
  assert.deepEqual(pdvReadRetryDecision({failure:"pdv_rate_limited",attempt:0}),{action:"stop"});
});
