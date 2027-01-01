import test from "node:test";
import assert from "node:assert/strict";
import {createClient} from "@supabase/supabase-js";
import {readRubiCheckoutThumbnails} from "../src/pdv-legal/rubi-checkout-thumbnail.ts";

const scope={org:"org",site:"site",camera:"checkout"},signal=new AbortController().signal;
const at=(second:number)=>Date.UTC(2024,1,1,12,0,second);
const iso=(second:number)=>new Date(at(second)).toISOString();
const windows=[{id:"a",fromMs:at(0),toMs:at(600)},{id:"b",fromMs:at(600),toMs:at(660)}];
const expires_at="2099-01-01T00:00:00Z";
const frame=(n:number,t:number)=>({id:"a0000000-0000-4000-8000-"+String(n).padStart(12,"0"),
 captured_at:iso(t),kind:"event_keyframe",mime_type:"image/jpeg",expires_at,events:{expires_at}});
function fixture(body:unknown,status=200){
 const queries:URL[]=[];
 const db=createClient("https://db.invalid","fixture",{
  auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
  global:{fetch:async input=>{
   queries.push(new URL(String(input)));
   return Response.json(body,{status});
  }}
 });
 return {db,queries};
}
test("CAIXA faz uma consulta filtrada por página e usa o período inteiro sem depender do relatório ou do vídeo",async()=>{
 const {db,queries}=fixture([frame(1,1),frame(2,300),frame(3,600)]);
 const photos=await readRubiCheckoutThumbnails(db,scope,windows,signal);
 assert.deepEqual([...photos],[["a",frame(2,300).id],["b",frame(3,600).id]]);
 assert.equal(queries.length,1);
 assert.equal(queries[0].pathname,"/rest/v1/storage_assets");
 const q=queries[0].searchParams;
 assert.match(q.get("select")!,/events!storage_assets_event_id_fkey!inner\(expires_at\)/);
 for(const prefix of ["","events."]){
  assert.equal(q.get(prefix+"organization_id"),"eq.org");
  assert.equal(q.get(prefix+"camera_id"),"eq.checkout");
  assert.equal(q.get(prefix+"deleted_at"),"is.null");
  assert.match(q.get(prefix+"expires_at")!,/^gt\./);
 }
 assert.equal(q.get("events.site_id"),"eq.site");
 assert.equal(q.get("status"),"eq.ready");
 assert.equal(q.get("mime_type"),"eq.image/jpeg");
 assert.equal(q.get("kind"),"in.(event_keyframe,analysis_frame)");
 assert.equal(q.get("limit"),"1000");
 assert.equal(q.get("or"),"(and(captured_at.gte."+iso(0)+",captured_at.lt."+iso(600)+"),and(captured_at.gte."+iso(600)+",captured_at.lt."+iso(660)+"))");
});
test("CAIXA respeita intervalo semiaberto e ignora vídeo, exclusões por validade, evento ausente e identificador inválido",async()=>{
 const valid=frame(1,300);
 const {db}=fixture([frame(2,-1),frame(3,660),{...valid,id:"../x"},{...valid,mime_type:"video/mp4"},
  {...valid,kind:"preserved_clip"},{...valid,expires_at:iso(0)},{...valid,events:null},
  {...valid,events:{expires_at:iso(0)}},{...valid,captured_at:"?"},frame(4,600)]);
 assert.deepEqual([...(await readRubiCheckoutThumbnails(db,scope,windows,signal))],[["b",frame(4,600).id]]);
});
test("CAIXA permite quadro de análise e prefere quadro-chave na mesma distância, independentemente da ordem",async()=>{
 const a={...frame(1,300),kind:"analysis_frame"},b=frame(2,300),c={...frame(3,610),kind:"analysis_frame"};
 for(const ordered of [[a,b,c],[c,b,a]]){
  const {db}=fixture(ordered);
  assert.deepEqual([...(await readRubiCheckoutThumbnails(db,scope,windows,signal))],[["a",b.id],["b",c.id]]);
 }
});
test("sem consulta para página excessiva ou inválida e sem miniatura após erro de autorização",async()=>{
 const {db,queries}=fixture({message:"denied"},403);
 for(const page of [[],Array(21).fill(windows[0]),[{...windows[0],toMs:NaN}]]){
  assert.equal((await readRubiCheckoutThumbnails(db,scope,page,signal)).size,0);
 }
 assert.equal((await readRubiCheckoutThumbnails(db,scope,windows,AbortSignal.abort())).size,0);
 assert.equal(queries.length,0);
 assert.equal((await readRubiCheckoutThumbnails(db,scope,windows,signal)).size,0);
 assert.equal(queries.length,1);
});
