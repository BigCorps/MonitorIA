/** Explicit paid experiment only; fixed SYNTHETIC corpus, no database/DSN/client data.
 * Run manually after authorizing a server key/network; never imported by product/tests.
 * Max 64 corpus inputs + 20 latency samples, conservative input ceiling < $0.01.
 */
import OpenAI from "openai";
import { writeFile, mkdir } from "node:fs/promises";
import { EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, estimateEmbeddingCost, projectEmbeddingQuery, validEmbedding } from "../src/assistant/embedding-v3";
const scenes = [
  { id:"delivery",text:"Entregador deixou uma caixa de encomenda na porta",type:"delivery",age:"adult" },
  { id:"receiving",text:"Recebimento de remessa no balcão",type:"delivery",age:"adult" },
  { id:"box",text:"Caixa permaneceu parada no balcão",type:"object_present",age:null },
  { id:"child",text:"Criança entrou pela porta usando mochila",type:"person_entered",age:"child" },
  { id:"adult",text:"Pessoa adulta saiu pela porta",type:"person_exited",age:"adult" },
  { id:"text-child",text:"Objeto com texto infantil na caixa",type:"object_present",age:null },
  { id:"removal",text:"Pessoa retirou objeto do balcão",type:"object_removed",age:"adult" },
  { id:"car",text:"Carro vermelho entrou na área",type:"vehicle_entered",age:null },
  { id:"motorbike",text:"Moto estacionada na entrada",type:"vehicle_present",age:null },
  { id:"dog",text:"Cachorro atravessou o portão",type:"animal_present",age:null },
  { id:"queue",text:"Clientes esperaram atendimento em fila",type:"person_present",age:"adult" },
  { id:"helmet",text:"Pessoa passou com capacete",type:"person_present",age:"adult" },
  { id:"bicycle",text:"Bicicleta permaneceu na entrada",type:"vehicle_present",age:null },
  { id:"guitar",text:"Instrumento musical violão permaneceu sobre mesa",type:"object_present",age:null },
  { id:"papers",text:"Funcionário organizou papéis e documentos",type:"object_moved",age:"adult" },
  { id:"neutral",text:"Registro neutro de luminosidade",type:"scene_change",age:null },
];
const questions = [
  {text:"entrega de encomenda",gold:["delivery","receiving"]},
  {text:"recebimento de remessa",gold:["delivery","receiving"]},
  {text:"pacote na porta",gold:["delivery"]},
  {text:"caixa no balcão",gold:["receiving","box"]},
  {text:"criança com mochila",gold:["child"],age:"child"},
  {text:"pessoa adulta saindo",gold:["adult"],age:"adult"},
  {text:"criança",gold:["child"],age:"child"},
  {text:"objeto retirado",gold:["removal"]},
  {text:"carro vermelho",gold:["car"]},
  {text:"moto na entrada",gold:["motorbike"]},
  {text:"animal no portão",gold:["dog"]},
  {text:"fila de clientes",gold:["queue"]},
  {text:"pessoa com capacete",gold:["helmet"]},
  {text:"bicicleta",gold:["bicycle"]},
  {text:"violão sobre mesa",gold:["guitar"]},
  {text:"papéis organizados",gold:["papers"]},
  {text:"caminhão",gold:[]},
  {text:"incêndio",gold:[]},
  {text:"pessoa sem mochila",gold:["adult","removal","queue","helmet","papers"],age:"adult"},
  {text:'"caixa vermelha"',gold:[]},
];
const projectedScenes=scenes.map(s=>projectEmbeddingQuery(`${s.text} ${s.type}`)??"acontecimento atividade");
const projectedQuestions=questions.map(q=>projectEmbeddingQuery(q.text));
const all=[...new Set([...scenes.map(s=>s.text),...questions.map(q=>q.text),...projectedScenes,...projectedQuestions.filter((q):q is string=>q!==null)])];
const latencySamples=20;
const latencyText="acontecimento entrega pacote";
const conservativeTokens=all.reduce((n,t)=>n+Buffer.byteLength(t),0)+latencySamples*Buffer.byteLength(latencyText);
if(all.length>64 || estimateEmbeddingCost(conservativeTokens)>=.01)throw new Error("synthetic_experiment_budget_exceeded");
const key=process.env.OPENAI_API_KEY?.trim();if(!key)throw new Error("embedding_experiment_requires_configured_server_key");
const client=new OpenAI({apiKey:key,maxRetries:0,timeout:5000});
const vectors=new Map<string,number[]>();let tokens=0,requests=0;
const percentile=(values:number[],p:number)=>[...values].sort((a,b)=>a-b)[Math.max(0,Math.ceil(values.length*p)-1)];
async function request(texts:string[]) {
  requests++;const start=performance.now();
  const response=await client.embeddings.create({model:EMBEDDING_MODEL,dimensions:EMBEDDING_DIMENSIONS,input:texts,encoding_format:"float"},{signal:AbortSignal.timeout(5000)});
  const rows=[...response.data].sort((a,b)=>a.index-b.index);
  if(response.model!==EMBEDDING_MODEL || rows.length!==texts.length || rows.some((r,i)=>r.index!==i || !validEmbedding(r.embedding)))throw new Error("embedding_experiment_response_invalid");
  tokens+=response.usage.total_tokens;return {vectors:rows.map(r=>r.embedding),latencyMs:performance.now()-start};
}
for(let offset=0;offset<all.length;offset+=16) {
  const inputs=all.slice(offset,offset+16);const batch=await request(inputs);
  inputs.forEach((text,index)=>vectors.set(text,batch.vectors[index]));
}
const timings:number[]=[];let providerFailures=0;
for(let i=0;i<latencySamples;i++) {
  try {timings.push((await request([latencyText])).latencyMs);}catch {providerFailures++;}
}
const distance=(a:number[],b:number[])=>1-a.reduce((sum,v,i)=>sum+v*b[i],0)/Math.sqrt(a.reduce((sum,v)=>sum+v*v,0)*b.reduce((sum,v)=>sum+v*v,0));
const results:any[]=[];
for(const mode of ["rawSynthetic","controlledProjection"] as const) for(const threshold of [.2,.25,.3,.35,.4,.5]) {
  let hits=0,retrieved=0,gold=0,emptyFalsePositives=0,evaluated=0;const details:any[]=[];
  for(const [i,q] of questions.entries()) {
    const text=mode==="rawSynthetic"?q.text:projectedQuestions[i];
    // Product deliberately keeps negation/exact/unmapped intentions lexical.
    if(!text) {details.push({question:q.text,semanticSkipped:true});continue;}
    evaluated++;const expected=new Set(q.gold);gold+=expected.size;
    const selected=scenes.map((scene,index)=>({id:scene.id,age:scene.age,distance:distance(vectors.get(text)!,vectors.get(mode==="rawSynthetic"?scene.text:projectedScenes[index])!)}))
      .filter(s=>(!("age" in q) || s.age===q.age)&&s.distance<=threshold).sort((a,b)=>a.distance-b.distance).slice(0,5);
    const found=selected.filter(s=>expected.has(s.id)).length;hits+=found;retrieved+=selected.length;
    if(!expected.size)emptyFalsePositives+=selected.length;
    details.push({question:q.text,expected:q.gold,selected:selected.map(s=>({id:s.id,distance:+s.distance.toFixed(4)}))});
  }
  results.push({mode,threshold,evaluated,precision:retrieved?hits/retrieved:1,recall:gold?hits/gold:1,falsePositives:retrieved-hits,emptyFalsePositives,details});
}
const report={label:"Real text-embedding-3-small, exclusively fixed SYNTHETIC data; NOT production relevance",model:EMBEDDING_MODEL,dimensions:EMBEDDING_DIMENSIONS,
 scenes:scenes.length,questions:questions.length,semanticProjectionCoverage:projectedQuestions.filter(Boolean).length/questions.length,
 unmappedOrUnsafeQuestions:questions.filter((_,i)=>!projectedQuestions[i]).map(q=>q.text),results,
 latency:{attempts:latencySamples,successes:timings.length,providerFailures,p50Ms:timings.length?percentile(timings,.5):null,p95Ms:timings.length?percentile(timings,.95):null,
  over1000Ms:timings.filter(t=>t>1000).length,over1500Ms:timings.filter(t=>t>1500).length,over2000Ms:timings.filter(t=>t>2000).length,
  measurementTimeoutMs:5000},usage:{requests,tokens,estimatedCostUsd:estimateEmbeddingCost(tokens),conservativeInputTokenCeiling:conservativeTokens},
 limitations:["Small hand-authored Portuguese synthetic corpus; no camera/customer data","Gold labels are subjective and do not validate vision detection","Age filter uses synthetic structured data, never a semantic inference","Samples from one region/time; provider failures may still have incurred uncertain charges","Raw-text baseline exists only in this isolated script; product never sends free text"]};
await mkdir('work',{recursive:true});await writeFile('work/embedding-real-eval.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,results:results.map(({details,...metric})=>metric)},null,2));
