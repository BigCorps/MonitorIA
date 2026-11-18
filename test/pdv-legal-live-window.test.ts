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

test("recupera atraso de 41 minutos numa única janela fiscal contígua",()=>{
  const result=nextLivePdvWindow({
    activatedAt:activation,
    lastSuccessfulAt:"2026-11-18T18:08:31.000Z",
    now:"2026-11-18T18:49:31.000Z",
  });
  assert.deepEqual(result,{
    from:"2026-11-18T18:03:31.000Z",
    to:"2026-11-18T18:48:31.000Z",
    recheck:true,
  });
});
test("limita a recuperação a 60 minutos e não pula lacunas após indisponibilidade",()=>{
  const result=nextLivePdvWindow({
    activatedAt:activation,
    lastSuccessfulAt:"2026-11-18T12:00:00.000Z",
    now:"2026-11-18T18:00:00.000Z",
  });
  assert.deepEqual(result,{
    from:"2026-11-18T11:55:00.000Z",
    to:"2026-11-18T12:55:00.000Z",
    recheck:true,
  });
});
