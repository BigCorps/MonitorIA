import assert from "node:assert/strict";
import test from "node:test";
import { planPdvSync, mayAdvanceCheckpoint, pdvSaleIdempotencyKey } from "../src/pdv-legal/sync-plan";
import { createPdvTokenLease, withPdvToken } from "../src/pdv-legal/token-lease";
import { countCrossings, type CrossingSample } from "../src/pdv-legal/visual-crossings";
import { compareCheckout } from "../src/pdv-legal/reconciliation";
import { normalizePdvLegalSale } from "../src/pdv-legal/contract";

test("sync ignora a janela cloud recente e relê vendas para capturar estornos tardios", () => {
  const plan = planPdvSync({
    nowIso: "2026-10-15T10:00:00-03:00",
    initialSinceIso: "2026-10-10T09:00:00-03:00",
    lastSuccessfulAtIso: "2026-10-15T09:00:00-03:00",
  });
  assert.equal(plan.length, 1);
  assert.equal(plan[0]?.recheck, true);
  assert.equal(plan[0]?.to, "2026-10-15T12:57:00.000Z");
  assert.equal(plan[0]?.from, "2026-10-14T12:00:00.000Z");
});
test("sync divide 21 dias em blocos de no máximo 9 dias; não considera limite observado como SLA", () => {
  const plan = planPdvSync({
    nowIso: "2026-10-22T00:00:00Z",
    initialSinceIso: "2026-10-01T00:00:00Z", lastSuccessfulAtIso: null,
  });
  assert.equal(plan.length, 3);
  for (const x of plan) assert.ok(Date.parse(x.to) - Date.parse(x.from) <= 9 * 86400000);
  assert.equal(plan[0]?.recheck, false);
});
test("checkpoint só muda com páginas, detalhes e gravações todos confirmados", () => {
  for (const field of ["pagesComplete", "allDetailsComplete", "allWritesCommitted"] as const) {
    assert.equal(mayAdvanceCheckpoint({ pagesComplete:true, allDetailsComplete:true, allWritesCommitted:true, [field]:false }),false);
  }
  assert.equal(mayAdvanceCheckpoint({ pagesComplete:true, allDetailsComplete:true, allWritesCommitted:true }),true);
});
test("sync recusa relógio sem fuso, janela inválida e chave de venda incompleta", () => {
  assert.throws(() => planPdvSync({nowIso:"2026-10-15T10:00:00",initialSinceIso:"2026-10-14T00:00:00Z",lastSuccessfulAtIso:null}),/timezone/);
  assert.throws(() => planPdvSync({nowIso:"2026-10-15T10:00:00Z",initialSinceIso:"2026-10-14T00:00:00Z",lastSuccessfulAtIso:null,cloudLagSeconds:30}),/window_invalid/);
  assert.notEqual(pdvSaleIdempotencyKey({organizationId:"A",branchId:"37651",terminalId:"1",saleId:"1"}),
                  pdvSaleIdempotencyKey({organizationId:"A",branchId:"37651",terminalId:"2",saleId:"1"}));
  assert.throws(() => pdvSaleIdempotencyKey({organizationId:"A",branchId:"",terminalId:"1",saleId:"1"}),/key_invalid/);
});
test("token tem renovação antecipada e singleflight por instância", async () => {
  let now = 1000, calls = 0;
  const lease = createPdvTokenLease(async () => ({accessToken:"jwt-" + ++calls, expiresIn:600}),()=>now);
  assert.deepEqual(await Promise.all([lease.get(),lease.get(),lease.get()]),["jwt-1","jwt-1","jwt-1"]);
  assert.equal(calls,1);
  // A ten-minute provider grant refreshes one minute early. Long grants
  // retain the maximum five-minute safety margin.
  now += 539_999;
  assert.equal(await lease.get(), "jwt-1");
  now += 1;
  assert.deepEqual(await Promise.all([lease.get(), lease.get()]), ["jwt-2", "jwt-2"]);
  assert.equal(calls, 2);
  lease.invalidateIfUsed("jwt-1");
  assert.equal(await lease.get(), "jwt-2");

  let hourClock = 1000, hourCalls = 0;
  const longLease = createPdvTokenLease(async () => ({accessToken: "long-" + ++hourCalls, expiresIn: 3600}), () => hourClock);
  assert.equal(await longLease.get(), "long-1");
  hourClock += 3_299_999;
  assert.equal(await longLease.get(), "long-1");
  hourClock += 1;
  assert.equal(await longLease.get(), "long-2");
});
test("401 aceita um único refresh; erro de fornecedor nunca vira repetição indefinida", async () => {
  let n=0, reads=0;
  const lease=createPdvTokenLease(async()=>({accessToken:"jwt-"+ ++n,expiresIn:600}));
  const result=await withPdvToken(lease,async token=>{
    reads++; if(token==="jwt-1") throw new Error("pdv_token_expired"); return token;
  });
  assert.equal(result,"jwt-2"); assert.equal(reads,2);
  await assert.rejects(()=>withPdvToken(lease,async()=>{throw new Error("pdv_token_expired")}),/pdv_token_expired/);
});
const sample=(id:string,trackId:string,movement:CrossingSample["movement"],s:number,confidence=0.99):CrossingSample=>({
  observationId:id,trackId,movement,confidence,timestamp:"2026-10-15T09:02:"+String(s).padStart(2,"0")+"-03:00",
});
const input=(samples:CrossingSample[])=>({
  branchId:"37651",terminalId:"2",startedAt:"2026-10-15T09:02:00-03:00",
  endedAt:"2026-10-15T09:03:00-03:00",clockOffsetSeconds:0,samples,
});
test("visual anotado conta unidades individuais e ignora passagem repetida no mesmo track",()=>{
  const r=countCrossings(input([
    sample("1","lataA","presented",1),sample("2","lataA","bagged",2),
    sample("3","lataA","bagged",3),sample("4","lataB","presented",4),
    sample("5","lataB","bagged",5),
  ]));
  assert.equal(r.status,"counted");assert.equal(r.countedTracks,2);assert.equal(r.visual.observedUnits,2);
});
test("retorno de produto desconta uma unidade; sobreposição obriga revisão",()=>{
  const r=countCrossings(input([
    sample("1","a","presented",1),sample("2","a","bagged",2),sample("3","a","returned",3),
  ]));
  assert.equal(r.visual.observedUnits,0);assert.equal(r.returnedTracks,1);
  const unclear=countCrossings(input([sample("1","b","bagged",4)]));
  assert.equal(unclear.status,"inconclusive");assert.equal(unclear.visual.observedUnits,null);
  assert.equal(countCrossings(input([sample("1","c","occluded",4)])).reason,"occlusion");
});
test("tracks e timestamps inválidos não produzem alerta",()=>{
  const repeated=countCrossings(input([sample("same","a","presented",1),sample("same","a","bagged",2)]));
  assert.equal(repeated.reason,"invalid");
  const low=countCrossings(input([sample("1","a","presented",1,0.4)]));
  assert.equal(low.reason,"uncertain");
  const noTimezone=countCrossings({...input([sample("1","a","presented",1)]),endedAt:"2026-10-15T09:03:00"});
  assert.equal(noTimezone.reason,"invalid");
});
test("conciliação end-to-end funciona apenas com anotação confiável e venda inequívoca",()=>{
  const visual=countCrossings(input([
    sample("1","a","presented",2),sample("2","a","bagged",3),
    sample("3","b","presented",4),sample("4","b","bagged",5),
  ]));
  const sale=normalizePdvLegalSale({
    vendaId:12,lojaId:37651,terminalId:2,
    dtAbertura:"2026-10-15T09:02:00-03:00",
    dtRecebimento:"2026-10-15T09:02:40-03:00",
    valorTotal:10,formaPgtos:[{forma:"PIX"}],
    itens:[{quantidade:1,isCancelado:false,codRef:"COD"}],
  });
  const result=compareCheckout(visual.visual,[sale]);
  assert.equal(result.status,"review");
  assert.equal(result.status==="review" ? result.difference : null,1);
});

test("metadados crus de trajetórias nunca entram no resumo visual inconclusivo",()=>{
  const r=countCrossings(input([sample("SENSITIVE_TRACK_ID","SENSITIVE_TRACK_ID","occluded",4)]));
  assert.doesNotMatch(JSON.stringify(r.visual),/SENSITIVE_TRACK_ID|samples|movement/);
});
