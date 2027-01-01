import assert from "node:assert/strict";
import test from "node:test";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {RubiRescue,RubiRescueBrowser,rescueClip,rescueWindow} from "../app/dashboard/sessions/rubi-rescue";

const row={eventId:"11111111-1111-4111-8111-111111111111",index:1,total:2,partial:true,
 fromMs:Date.parse("2027-01-01T02:11:10Z"),toMs:Date.parse("2027-01-01T02:15:01Z")};
test("o Caixa mostra o pedido em Brasília e separa os cortes sem carregar mídia no início",()=>{
 const html=renderToStaticMarkup(createElement(RubiRescue,{rows:[row,{...row,index:2}]}));
 assert.match(html,/31\/12\/2026 · 23:11:10 – 23:15:01 BRT/);
 assert.match(html,/Recuperação parcial · trecho 1 de 2.*Recuperação parcial · trecho 2 de 2/);
 assert.equal(html.match(/aria-expanded="false"/g)?.length,2);
 assert.doesNotMatch(html,/<video|<source|\/api\/|https?:|venda|sincronizado|par registrado/i);
 assert.match(renderToStaticMarkup(createElement(RubiRescue,{rows:[]})),/Nenhum vídeo/);
});
test("a seleção usa somente a rota local do acontecimento e o índice do trecho",()=>{
 assert.equal(rescueClip({...row,index:2})?.url,`/api/pdv/rubi-rescue/${row.eventId}/2`);
 assert.equal(rescueClip({...row,eventId:"../videos"}),null);
 assert.equal(rescueClip({...row,index:0}),null);
 assert.equal(rescueClip({...row,index:3}),null);
 assert.equal(rescueClip({...row,total:1,partial:false})?.label,"Caixa · Vídeo recuperado");
});
test("a lista e o detalhe só consultam após o clique e não pré-carregam vídeos",()=>{
 let calls=0;
 const loadAction=async()=>{calls++;return [row];};
 for(const focus of [undefined,{a:row.fromMs,b:row.toMs}]){
  const html=renderToStaticMarkup(createElement(RubiRescueBrowser,{loadAction,focus}));
  assert.match(html,focus?/neste trecho/:/31\/12\/2026/);
  assert.doesNotMatch(html,/api\/pdv|<video|<source|23:11:10/);
 }
 assert.equal(calls,0);
});
test("a seleção mostra as duas partes de pedidos sobrepostos e descarta horários adjacentes",()=>{
 const rows=[row,{...row,index:2}];
 const a=row.fromMs,b=row.toMs;
 assert.deepEqual(rescueWindow(rows,{a:a+100,b:b-50}),rows);
 assert.deepEqual(rescueWindow(rows,{a:b,b:b+100}),[]);
 assert.deepEqual(rescueWindow(rows,{a:a-100,b:a}),[]);
 assert.deepEqual(rescueWindow([{...row,fromMs:a+86400000,toMs:b+86400000}]),[]);
});
