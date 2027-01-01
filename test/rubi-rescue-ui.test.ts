import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {rescueClip,rescueWindow,matchEventRescues} from "../src/pdv-legal/rubi-rescue-media";
import {periodContextVideos} from "../src/pdv-legal/rubi-period-media";

const row={eventId:"11111111-1111-4111-8111-111111111111",index:1,total:2,partial:true,
 fromMs:Date.parse("2027-01-01T02:11:10Z"),toMs:Date.parse("2027-01-01T02:15:01Z")};
const a=row.fromMs,b=row.toMs,rows=[row,{...row,index:2}];
const other="11111111-1111-4111-8111-111111111112";
const camera={site:"site",general:"g",checkout:"c"};
const event={id:row.eventId,cameraId:"c",siteId:"site",startedAt:new Date(a).toISOString(),endedAt:new Date(b).toISOString()};

test("galeria normal, sem ação separada, rótulo de origem ou download do acervo",()=>{
 for(const path of ["sessions/rubi-daily-periods.tsx","sessions/[sessionId]/page.tsx","events/pdv-sale/page.tsx","events/[eventId]/event-media.tsx"]){
  const source=readFileSync(new URL("../app/dashboard/"+path,import.meta.url),"utf8");
  assert.doesNotMatch(source,/RubiRescueBrowser|loadRubiRescues|vídeos? recuperados?|caixa recuperado/i);
 }
 const clips=periodContextVideos({a,b},[],rows);
 assert.equal(clips.length,2);
 assert.ok(clips.every(c=>c.onDemand&&!('downloadUrl' in c)&&!/(recuper|resgat)/i.test(c.label)));
 assert.match(clips[1].label,/parcial 2 de 2/);
});
test("seleção usa a rota autenticada do evento, com horário de Brasília e fragmento válido",()=>{
 assert.equal(rescueClip({...row,index:2})?.url,`/api/pdv/rubi-rescue/${row.eventId}/2`);
 assert.equal(rescueClip(row)?.interval,"23:11:10 – 23:15:01");
 for(const delta of [{eventId:"../videos"},{index:0},{index:3},{total:2,partial:false},{fromMs:b},{toMs:b+86400000}])
  assert.equal(rescueClip({...row,...delta}),null);
});
test("partes adjacentes só recebem o trecho com interseção positiva, sem repetição",()=>{
 assert.deepEqual(rescueWindow([...rows,row],{a:a+100,b:b-50}),rows);
 for(const focus of [{a:b,b:b+100},{a:a-100,b:a},{a:b,b:a},{a,b:NaN}])
  assert.deepEqual(rescueWindow(rows,focus),[]);
 assert.deepEqual(rescueWindow([{...row,fromMs:a+86400000,toMs:b+86400000}],{a,b}),[]);
});
test("Caixa exige evento exato, Geral só contexto local dentro do intervalo",()=>{
 const matches=(delta:Partial<typeof event>)=>matchEventRescues([{...event,...delta}],camera,rows);
 assert.deepEqual(matches({}).get(event.id),rows);
 assert.equal(matches({id:other}).size,0);
 assert.deepEqual(matches({id:other,cameraId:"g"}).get(other),rows);
 for(const d of [{siteId:"other"},{cameraId:"other"},{cameraId:"g",startedAt:event.endedAt},
    {cameraId:"g",endedAt:""},{startedAt:"2026-12-30T03:00Z"}])assert.equal(matches(d).size,0);
});
test("clipe nativo tem prioridade no mesmo evento, sem usar fotos ou clipes da margem como vídeo",()=>{
 const exact={from:a,to:b,camera:"Caixa" as const,eventId:row.eventId,clipId:other};
 const clips=periodContextVideos({a,b},[exact,exact,{...exact,from:b,to:b+1,clipId:row.eventId}],rows);
 assert.equal(clips.length,1);
 assert.equal(clips[0].url,"/api/storage-assets/"+other);
 assert.equal(periodContextVideos({a,b},[{...exact,clipId:undefined,imageId:other}],rows).length,2);
 assert.equal(periodContextVideos({a,b},[{...exact,clipId:"../"}],[]).length,0);
});
