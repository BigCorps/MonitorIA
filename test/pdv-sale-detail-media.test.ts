import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {selectPdvRepresentativeFrames,selectPdvSaleThumbnailFrame,summarizePdvTemporalObservation,LEGACY_PDV_GENERIC_SUMMARY} from "../src/pdv-legal/sale-evidence-presentation";

test("a venda apresenta exatamente o primeiro, o central e o último quadro, mesmo com muitos trechos",()=>{
 assert.deepEqual(selectPdvRepresentativeFrames([]),[]);
 assert.deepEqual(selectPdvRepresentativeFrames([1]),[1]);
 assert.deepEqual(selectPdvRepresentativeFrames([1,2]),[1,2]);
 assert.deepEqual(selectPdvRepresentativeFrames([1,2,3]),[1,2,3]);
 assert.deepEqual(selectPdvRepresentativeFrames(Array.from({length:64},(_,i)=>i)),[0,31,63]);
 assert.deepEqual(selectPdvRepresentativeFrames(Array.from({length:128},(_,i)=>i)),[0,63,127]);
});

test("card de venda fiscal mostra imagem intermediária sem alterar a galeria de detalhes",()=>{
 assert.equal(selectPdvSaleThumbnailFrame([],null),null);
 assert.equal(selectPdvSaleThumbnailFrame([],"preview"),"preview");
 assert.equal(selectPdvSaleThumbnailFrame(["início"]), "início");
 assert.equal(selectPdvSaleThumbnailFrame(["início","fim"]), "fim");
 assert.equal(selectPdvSaleThumbnailFrame(["início","meio","fim"]), "meio");
 assert.equal(selectPdvSaleThumbnailFrame([0,1,2,3,4]),2);
 const images=selectPdvRepresentativeFrames(Array.from({length:64},(_,i)=>i));
 assert.deepEqual(images,[0,31,63]);
 assert.equal(selectPdvSaleThumbnailFrame(images,999),31);
 const read=readFile(new URL("../src/pdv-legal/sale-visual-evidence.ts",import.meta.url),"utf8");
 return read.then(source=>{
  assert.match(source,/image:selectPdvSaleThumbnailFrame\(images,previews\[0\]\?\?null\)/);
  assert.match(source,/images:PdvSaleImage\[\]=selectPdvRepresentativeFrames/);
 });
});

const uuid=(id:number)=>"00000000-0000-4000-8000-"+String(id).padStart(12,"0");
const observation={
 version:1,sessionActivity:"checkout" as const,
 tracks:[
  {trackId:"track-1",confidence:.45,probableClass:"packaged_item" as const,
   movements:[
    {movement:"presented" as const,evidenceIds:[uuid(1),uuid(2)],confidence:.38},
    {movement:"occluded" as const,evidenceIds:[uuid(2),uuid(3)],confidence:.32},
   ]},
  {trackId:"track-2",confidence:.5,probableClass:"packaged_item" as const,
   movements:[
    {movement:"presented" as const,evidenceIds:[uuid(4),uuid(5)],confidence:.45},
    {movement:"presented" as const,evidenceIds:[uuid(5),uuid(6)],confidence:.48},
   ]},
 ],
 uncertainties:["identity_ambiguous" as const,"incomplete_trajectory" as const],
};

test("gera relato útil com sequências e incerteza, sem reanalisar nem inventar produto",()=>{
 const result=summarizePdvTemporalObservation(observation);
 assert.ok(result);
 assert.ok(result.description.length<=500);
 assert.doesNotMatch(result.description,/…/,"narrative must never end with cut-off fragments");
 assert.match(result.description,/IA sugeriu/);
 assert.match(result.description,/embalagem/);
 assert.match(result.description,/apresentado no balcão/);
 assert.match(result.description,/encoberto/);
 assert.match(result.description,/mais de um momento/);
 assert.match(result.description,/trajetórias incompletas/);
 assert.match(result.description,/não confirma quais itens do cupom/);
 assert.equal(result.movements.length,2);
 assert.notEqual(result.description,LEGACY_PDV_GENERIC_SUMMARY);
});

test("relato menciona item parado visível no balcão sem inventar deslocamento",()=>{
 const stationary={version:1,sessionActivity:"checkout",
  tracks:[{trackId:"pack-1",confidence:.92,probableClass:"packaged_item",
   movements:[{movement:"on_counter",evidenceIds:[uuid(1),uuid(2)],confidence:.9}]}],
  uncertainties:[]};
 const summary=summarizePdvTemporalObservation(stationary);
 assert.ok(summary);
 assert.match(summary.description,/permaneceu visível sobre o balcão/);
 assert.deepEqual(summary.movements,["Produto possivelmente observado sobre o balcão"]);
 assert.doesNotMatch(summary.description,/foi aparentemente apresentado no balcão/);
});

test("não inventa movimento quando o modelo não registrou trajetórias",()=>{
 const result=summarizePdvTemporalObservation({version:1,sessionActivity:"uncertain",tracks:[],uncertainties:["insufficient_sequence"]});
 assert.ok(result);
 assert.equal(result.movements.length,0);
 assert.match(result.description,/não encontrou trajetórias/);
 assert.equal(summarizePdvTemporalObservation(null),null);
});

test("resumo persiste dentro do limite 500 em cenários com até 100 trajetórias",()=>{
 const tracks=Array.from({length:100},(_,i)=>({
  trackId:"track-"+i,confidence:.4,probableClass:"unknown",
  movements:Array.from({length:20},(_,j)=>({
   movement:j%2?"occluded":"presented",
   confidence:.35,
   evidenceIds:[uuid(100+j*2),uuid(101+j*2)],
  })),
 }));
 const result=summarizePdvTemporalObservation({
  version:1,sessionActivity:"uncertain",tracks,
  uncertainties:["occlusion","fast_motion","unidentified_object","identity_ambiguous","incomplete_trajectory","insufficient_sequence","camera_angle","lighting","other"],
 });
 assert.ok(result);
 assert.ok(result.description.length<=500);
 assert.ok(result.movements.length<=8);
});

test("tela PDV usa a mesma experiência de imagem/vídeo dos eventos comuns e download autorizado",async()=>{
 const read=(file:string)=>readFile(new URL("../"+file,import.meta.url),"utf8");
 const [page,media,evidence,snapshot,route]=await Promise.all([
  read("app/dashboard/events/pdv-sale/page.tsx"),
  read("app/dashboard/events/pdv-sale/sale-media.tsx"),
  read("src/pdv-legal/sale-visual-evidence.ts"),
  read("src/pdv-legal/sale-clip-analysis-snapshot.ts"),
  read("app/api/pdv/sale-clips/[clipId]/route.ts"),
 ]);
 assert.match(media,/from "\.\.\/\[eventId\]\/event-detail\.module\.css"/);
 assert.match(media,/<SpeedControlledVideo controls/);
 assert.match(media,/▶ Assistir vídeo/);
 assert.match(media,/Baixar vídeo/);
 assert.match(media,/downloadUrl/);
 assert.match(page,/<PdvSaleMedia images=\{images\} videos=\{videos\}/);
 assert.match(page,/O que a IA interpretou/);
 assert.match(page,/DashboardSectionTabs/);
 assert.match(page,/<h4>Movimentos identificados/);
 assert.match(page,/<h4>Explicação detalhada da IA<\/h4>/);
 assert.doesNotMatch(page,/<summary>Ver movimentos identificados/);
 assert.doesNotMatch(page,/<summary>Ver explicação detalhada da IA/);
 assert.match(evidence,/selectPdvRepresentativeFrames\(/);
 assert.match(evidence,/fallbackImages\.length\?fallbackImages:previews/);
 assert.match(evidence,/preferred\?\.status==="analyzed"\?preferred\.description:null/);
 assert.match(snapshot,/summarizePdvTemporalObservation\(visual\.analysis\.result\)/);
 assert.match(snapshot,/LEGACY_PDV_GENERIC_SUMMARY/);
 assert.match(snapshot,/OLD_PDV_NARRATIVE_PREFIX/);
 assert.match(route,/getAuthenticatedUser/);
 assert.match(route,/getCurrentOrganization/);
 assert.match(route,/pdv_legal_camera_bindings/);
 assert.match(route,/camera_entitlements/);
 assert.match(route,/searchParams\.get\("download"\)==="1"/);
 assert.match(route,/wantsDownload\?\{download:filename\}:undefined/);
});

test("miniatura PDV mantém a geometria independente de imagens, falhas e tamanho da análise",async()=>{
 const read=(file:string)=>readFile(new URL("../"+file,import.meta.url),"utf8");
 const [css,thumbnail,list]=await Promise.all([
  read("app/dashboard/events/events.module.css"),
  read("app/dashboard/events/pdv-sale-thumbnail.tsx"),
  read("app/dashboard/events/event-list.tsx"),
 ]);
 const rules=(selector:string)=>css.split(selector+" {").slice(1).map(rule=>rule.split("}")[0]!);
 const frame=rules('.card[data-source="pdv-legal"] > .thumbnail');
 assert.match(frame[0]!,/aspect-ratio:\s*4\s*\/\s*3/);
 assert.match(frame[0]!,/min-height:\s*0/);
 assert.match(frame[0]!,/max-height:\s*none/);
 assert.match(frame[0]!,/align-self:\s*center/);
 assert.match(rules('.card[data-source="pdv-legal"] > .thumbnail > img:not(.fallbackLogo)')[0]!,/position:\s*absolute/);
 assert.match(rules('.card[data-source="pdv-legal"] > .thumbnail > img:not(.fallbackLogo)')[0]!,/object-fit:\s*cover/);
 assert.match(rules(".pdvImageUnavailable")[0]!,/position:\s*absolute/);
 assert.match(rules(".pdvImageUnavailable")[0]!,/inset:\s*0/);
 assert.match(frame[1]!,/width:\s*min\(calc\(100% - 20px\), 320px\)/);
 assert.match(list,/data-source="pdv-legal">\s*<PdvSaleThumbnail/);
 assert.match(thumbnail,/return <div className=\{styles\.thumbnail\}>\s*\{src&&!failed\?/);
 assert.match(thumbnail,/onError=\{\(\)=>setFailed\(true\)\}/);
});
