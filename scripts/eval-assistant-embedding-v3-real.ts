/** Explicit paid experiment only; fixed SYNTHETIC corpus, no database/DSN/client data.
 * Run manually after authorizing a server key/network; never imported by product/tests.
 * Max 192 corpus inputs + 20 latency samples, conservative input ceiling < $0.01.
 */
import OpenAI from "openai";
import { writeFile, mkdir } from "node:fs/promises";
import { EMBEDDING_MODEL, EMBEDDING_DIMENSIONS, estimateEmbeddingCost, projectEmbeddingQuery, validEmbedding } from "../src/assistant/embedding-v3";
import fixture from "../test/fixtures/assistant-semantic-relevance-v2.json";
import { projectEmbeddingSource, EMBEDDING_TEXT_VERSION } from "../src/assistant/embedding-v3";
import { semanticCompatible } from "../src/assistant/semantic-compatibility-v3";
import { relevanceMetrics } from "../src/assistant/relevance-metrics-v3";
const { scenes, questions } = fixture;
const projectedScenes=scenes.map(s=>projectEmbeddingSource(s.text,s.type));
const projectedQuestions=questions.map(q=>projectEmbeddingQuery(q.text));
const all=[...new Set([...scenes.map(s=>s.text),...questions.map(q=>q.text),...projectedScenes,...projectedQuestions.filter((q):q is string=>q!==null)])];
const latencySamples=20;
const latencyText="acontecimento entrega pacote";
const conservativeTokens=all.reduce((n,t)=>n+Buffer.byteLength(t),0)+latencySamples*Buffer.byteLength(latencyText);
if(all.length>192 || estimateEmbeddingCost(conservativeTokens)>=.01)throw new Error("synthetic_experiment_budget_exceeded");
if(process.argv.includes("--plan")) {
  console.log(JSON.stringify({syntheticOnly:true,textVersion:EMBEDDING_TEXT_VERSION,scenes:scenes.length,questions:questions.length,
    uniqueInputs:all.length,latencySamples,conservativeTokens,maxEstimatedUsd:estimateEmbeddingCost(conservativeTokens),requiresSeparateAuthorization:true},null,2));
  process.exit(0);
}
if(process.env.MONITORIA_SYNTHETIC_EVAL_APPROVED!=="issue5-v2") throw new Error("separate_v2_experiment_authorization_required");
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
for(const mode of ["rawSynthetic","controlledProjectionV2Ungated","controlledProjectionV2Compatible"] as const)
 for(const split of ["calibration","holdout","all"] as const)
  for(const threshold of [.15,.2,.25,.3,.35]) for(const k of [5,12]) {
    let hits=0,retrieved=0,goldEligible=0,goldAll=0,emptyFalsePositives=0,evaluated=0,skipped=0;const details:any[]=[];
    for(const [i,q] of questions.entries()) {
      if(split!=="all"&&q.split!==split)continue;
      const expected=new Set(q.gold);goldAll+=expected.size;
      const text=mode==="rawSynthetic"?q.text:projectedQuestions[i];
      if(!text) {skipped++;details.push({question:q.text,semanticSkipped:true,expected:q.gold});continue;}
      evaluated++;goldEligible+=expected.size;
      const selected=scenes.map((scene,index)=>({scene,distance:distance(vectors.get(text)!,vectors.get(mode==="rawSynthetic"?scene.text:projectedScenes[index])!)}))
        .filter(({scene,distance})=>(!q.age||(scene.age===q.age&&(scene.ageConfidence??0)>=.6))&&distance<=threshold&&
          (mode!=="controlledProjectionV2Compatible"||semanticCompatible(q.text,scene,q.age)))
        .sort((a,b)=>a.distance-b.distance||a.scene.id.localeCompare(b.scene.id)).slice(0,k);
      const found=selected.filter(({scene})=>expected.has(scene.id)).length;hits+=found;retrieved+=selected.length;
      if(!expected.size)emptyFalsePositives+=selected.length;
      details.push({question:q.text,expected:q.gold,selected:selected.map(({scene,distance})=>({id:scene.id,distance:+distance.toFixed(4)}))});
    }
    const precision=retrieved?hits/retrieved:null,recall=goldEligible?hits/goldEligible:null;
    const ranking=relevanceMetrics(details.map(q=>({expected:q.expected,selected:q.selected?.map((s:any)=>s.id)??[],skipped:q.semanticSkipped})),k);
    results.push({mode,split,threshold,...ranking,evaluated,skipped,truePositives:hits,retrieved,goldEligible,goldAll,precision,
      recallEligible:recall,semanticRecallAll:goldAll?hits/goldAll:null,
      f1Eligible:precision!==null&&recall!==null&&precision+recall?2*precision*recall/(precision+recall):null,
      falsePositives:retrieved-hits,emptyFalsePositives,details});
  }
const report={label:"Real text-embedding-3-small, exclusively fixed SYNTHETIC data; NOT production relevance",model:EMBEDDING_MODEL,dimensions:EMBEDDING_DIMENSIONS,textVersion:EMBEDDING_TEXT_VERSION,
 scenes:scenes.length,questions:questions.length,semanticProjectionCoverage:projectedQuestions.filter(Boolean).length/questions.length,
 unmappedOrUnsafeQuestions:questions.filter((_,i)=>!projectedQuestions[i]).map(q=>q.text),results,
 latency:{attempts:latencySamples,successes:timings.length,providerFailures,p50Ms:timings.length?percentile(timings,.5):null,p95Ms:timings.length?percentile(timings,.95):null,
  over1000Ms:timings.filter(t=>t>1000).length,over1500Ms:timings.filter(t=>t>1500).length,over2000Ms:timings.filter(t=>t>2000).length,
  measurementTimeoutMs:5000},usage:{requests,tokens,estimatedCostUsd:estimateEmbeddingCost(tokens),conservativeInputTokenCeiling:conservativeTokens},
 limitations:["Small hand-authored Portuguese synthetic corpus; no camera/customer data","Gold labels are subjective and do not validate vision detection","Expanded holdout labels are fixed before calling the provider; do not tune thresholds on holdout","Semantic skipped queries remain in semanticRecallAll; lexical/end-to-end recall is not measured here","Age filter uses synthetic structured data, never a semantic inference","Samples from one region/time; provider failures may still have incurred uncertain charges","Raw-text baseline exists only in this isolated script; product never sends free text"]};
await mkdir('work',{recursive:true});await writeFile('work/embedding-real-eval.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({...report,results:results.map(({details,...metric})=>metric)},null,2));
