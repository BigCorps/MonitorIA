import test from "node:test";
import assert from "node:assert/strict";
import {interpretStoredSale,describePublishedCounterReview,summarizeSyndataStoredCounts} from "../src/pdv-legal/supplementary-review";
const base={videoReady:true,registeredUnits:1,hasItemCancellation:false,cancelledUnits:0,possibleItems:null};
const part={status:"ready",analysis_state:"analyzed",analysis_probable_items:0,analysis_counter_visible_items:null,analysis_uncertain_tracks:1,analysis_movements:["Produto possivelmente observado sobre o balcão"],analysis_summary:"Nas imagens amostradas, a IA sugeriu uma possível trajetória de garrafa ou lata, na qual o objeto permaneceu visível. Há limitações como oclusões e ângulo da câmera. Objetos não comerciais observados e excluídos da contagem: celular."};
test("stored uncertain bottle trajectory gives context but no inferred count",()=>{
 const opinion=interpretStoredSale({...base,parts:[part]});
 assert.equal(opinion?.status,"partial");assert.match(opinion!.summary,/garrafa ou lata/);assert.match(opinion!.summary,/celular/);assert.match(opinion!.summary,/oclusões/);assert.match(opinion!.summary,/não equivalem a produtos distintos/);
});
test("cancelled item prioritizes review but does not claim delivery or loss",()=>{
 const opinion=interpretStoredSale({...base,hasItemCancellation:true,cancelledUnits:1,parts:[part]});
 assert.equal(opinion?.status,"review");assert.match(opinion!.summary,/Não foi possível verificar se o item cancelado foi devolvido/);
});
test("multiple paid units with uncounted movements need review, not invented quantities",()=>{
 assert.equal(interpretStoredSale({...base,registeredUnits:6,parts:[part]})?.status,"review");
});
test("no trajectories is analyzed but insufficient, not zero products",()=>{
 const p=interpretStoredSale({...base,parts:[{...part,analysis_summary:null,analysis_uncertain_tracks:0,analysis_movements:[]}]});
 assert.equal(p?.status,"insufficient");assert.match(p!.summary,/não significa ausência/);
});
test("missing or incomplete evidence stays unavailable; positive completed count remains canonical",()=>{
 assert.equal(interpretStoredSale({...base,videoReady:false,parts:[part]})?.status,"unavailable");
 assert.equal(interpretStoredSale({...base,parts:[part,{...part,analysis_state:"pending"}]})?.status,"unavailable");
 assert.equal(interpretStoredSale({...base,possibleItems:2,parts:[part]}),null);
});

test("positive counts get a clear explanation without changing count or inventing products",()=>{
 const opinion=interpretStoredSale({...base,includePositive:true,registeredUnits:15,possibleItems:2,parts:[{...part,analysis_uncertain_tracks:12}]});
 assert.equal(opinion?.status,"review");assert.match(opinion!.summary,/12 trajetórias incertas/);assert.match(opinion!.summary,/Não são produtos adicionais confirmados/);
 const higher=interpretStoredSale({...base,includePositive:true,registeredUnits:2,possibleItems:3,hasItemCancellation:true,cancelledUnits:1,parts:[part]});
 assert.match(higher!.summary,/mais produtos/);assert.match(higher!.summary,/cancelados foram devolvidos/);
});
test("second count describes independently corroborated groups and never sums frames",()=>{
 const groups=[{kind:"packaged_item",count:2},{kind:"bottle_or_can",count:1}];
 const a={visibleItems:3,confidence:.87,evidenceId:"a",offsetMs:1000,groups},b={...a,evidenceId:"b",offsetMs:2000};
 const description=describePublishedCounterReview(3,[a,b]);
 assert.match(description!,/3 produtos simultaneamente em 2 quadros/);
 assert.match(description!,/2 embalagens/);assert.match(description!,/1 garrafa ou lata/);
 assert.equal(describePublishedCounterReview(3,[a,a]),undefined);
 assert.equal(describePublishedCounterReview(3,[a,{...b,confidence:.7}]),undefined);
 assert.equal(describePublishedCounterReview(3,[a,{...b,groups:[{kind:"packaged_item",count:2}]}]),undefined);
 assert.equal(describePublishedCounterReview(3,[a,{...b,offsetMs:1200}]),undefined);
});


test("Syndata zero is inconclusive, not a zero sale count; independent review is not fabricated",()=>{
 const counts=summarizeSyndataStoredCounts({parts:[{...part,part_index:0,part_count:1}],videoReady:true,publishedCounts:[]});
 assert.match(counts.first,/Inconclusiva/);
 assert.equal(counts.second,"Sem resultado publicado");
 assert.equal(counts.partial,false);
});
test("Syndata incomplete multipart analysis never sums or promotes a local count to a receipt total",()=>{
 const counts=summarizeSyndataStoredCounts({parts:[{...part,part_index:0,part_count:2,analysis_state:"inconclusive",analysis_probable_items:null},{...part,part_index:1,part_count:2,analysis_probable_items:2}],videoReady:true,publishedCounts:[]});
 assert.match(counts.first,/2 possíveis produtos em um trecho/);
 assert.match(counts.first,/não é o total da venda/);
 assert.equal(counts.partial,true);
 assert.equal(counts.second,"Sem resultado publicado");
});
test("Syndata published second count is separate and never summed across parts",()=>{
 const counts=summarizeSyndataStoredCounts({parts:[{...part,part_index:0,part_count:2,analysis_probable_items:1},{...part,part_index:1,part_count:2,analysis_probable_items:2}],videoReady:true,publishedCounts:[3,3]});
 assert.match(counts.first,/2 possíveis produtos/);
 assert.match(counts.second,/3 possíveis produtos simultaneamente/);
 assert.equal(counts.partial,false);
});

test("multipart shows per-segment independent counts without summing or substituting merged maximum",()=>{
 const p0={...part,part_index:0,part_count:2,analysis_probable_items:4,analysis_counter_visible_items:5};
 const p1={...part,part_index:1,part_count:2,analysis_probable_items:3,analysis_counter_visible_items:3};
 const counts=summarizeSyndataStoredCounts({parts:[p0,p1],videoReady:true,publishedCounts:[2,3],publishedByPart:[{partIndex:0,count:2},{partIndex:1,count:3}]});
 assert.match(counts.first,/4 possíveis produtos em um trecho/);assert.match(counts.second,/3 possíveis produtos simultaneamente/);
 assert.deepEqual(counts.segments,[{partIndex:0,first:"4 possíveis produtos",second:"2 possíveis produtos simultaneamente"},{partIndex:1,first:"3 possíveis produtos",second:"3 possíveis produtos simultaneamente"}]);
 const description=describePublishedCounterReview(2,[{visibleItems:2,confidence:.92,evidenceId:"a",offsetMs:0,groups:[{kind:"other_merchandise",count:2}]},{visibleItems:2,confidence:.92,evidenceId:"b",offsetMs:600,groups:[{kind:"other_merchandise",count:2}]}]);
 assert.match(description!,/2 mercadorias de outro tipo/);
});
