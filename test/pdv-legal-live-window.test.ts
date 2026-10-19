import test from "node:test";
import assert from "node:assert/strict";
import {nextLivePdvWindow} from "../src/pdv-legal/live-window";
const activation="2026-10-19T11:00:00.000Z";
test("câmera não gera importação retroativa antes de estar online",()=>{
  assert.equal(nextLivePdvWindow({activatedAt:activation,lastSuccessfulAt:null,now:activation}),null);
  assert.equal(nextLivePdvWindow({activatedAt:activation,lastSuccessfulAt:null,now:"2026-10-19T11:00:30Z"}),null);
  assert.deepEqual(nextLivePdvWindow({activatedAt:activation,lastSuccessfulAt:null,now:"2026-10-19T11:02:00Z"}),{
    from:activation,to:"2026-10-19T11:01:00.000Z",recheck:false,
  });
});
test("cobre novos cupons mantendo janela de revisão limitada sem buscar todo o histórico",()=>{
  assert.deepEqual(nextLivePdvWindow({activatedAt:activation,lastSuccessfulAt:"2026-10-19T11:03:00Z",now:"2026-10-19T11:10:00Z"}),{
    from:activation,to:"2026-10-19T11:09:00.000Z",recheck:true,
  });
  assert.equal(nextLivePdvWindow({activatedAt:activation,lastSuccessfulAt:"2026-10-19T11:07:00Z",now:"2026-10-19T11:08:00Z"}),null);
});
test("não aceita checkpoint anterior ao início do monitoramento",()=>{
  assert.throws(()=>nextLivePdvWindow({
    activatedAt:activation,lastSuccessfulAt:"2026-10-19T10:00:00Z",now:"2026-10-19T11:10:00Z",
  }),/pdv_live_window_invalid/);
});

test("revisar cinco minutos anteriores não trava o avanço do checkpoint",()=>{
  const first=nextLivePdvWindow({
    activatedAt:activation,lastSuccessfulAt:"2026-10-19T11:03:00Z",
    now:"2026-10-19T11:10:00Z",
  });
  assert.ok(first);
  const next=nextLivePdvWindow({
    activatedAt:activation,lastSuccessfulAt:first.to,
    now:"2026-10-19T11:13:00Z",
  });
  assert.ok(next);
  assert.ok(Date.parse(next.to)>Date.parse(first.to));
  assert.ok(Date.parse(next.from)<Date.parse(first.to));
});
