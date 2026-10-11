/** No provider or database calls. Censored old top-5 artifact; NOT a v2 embedding evaluation. */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import fixture from "../test/fixtures/assistant-semantic-relevance-v2.json";
import { projectEmbeddingQuery } from "../src/assistant/embedding-v3";
import { semanticCompatible } from "../src/assistant/semantic-compatibility-v3";

const file=process.argv[2];if(!file)throw new Error("synthetic_artifact_path_required");
const artifact=JSON.parse(await readFile(file,"utf8"));
if(artifact.scenes!==16||artifact.questions!==20||artifact.model!=="text-embedding-3-small")throw new Error("unexpected_synthetic_artifact");
const rows:any[]=artifact.results.filter((r:any)=>r.mode==="controlledProjection").map((row:any)=>{
  let truePositives=0,selected=0,goldEligible=0,goldAll=0,eligible=0,relevantSkipped=0,falseEmpty=0;
  const details=row.details.map((d:any)=>{
    const q=fixture.questions.find(q=>q.split==='calibration'&&q.text===d.question)!;
    // Preserve ORIGINAL gold and original 16 scenes; larger corpus gold cannot change historical metrics.
    const gold=new Set<string>((d.expected??q.gold).filter((id:string)=>fixture.scenes.slice(0,16).some(s=>s.id===id)));
    goldAll+=gold.size;
    if(d.semanticSkipped||!projectEmbeddingQuery(d.question)) {relevantSkipped+=gold.size;return {question:d.question,lexicalOnly:true};}
    eligible++;goldEligible+=gold.size;
    const kept=d.selected.filter((s:any)=>{
      const scene=fixture.scenes.slice(0,16).find(scene=>scene.id===s.id);
      return scene&&semanticCompatible(d.question,scene,q.age);
    });
    const hits=kept.filter((s:any)=>gold.has(s.id)).length;
    truePositives+=hits;selected+=kept.length;if(!gold.size)falseEmpty+=kept.length;
    return {question:d.question,expected:[...gold],kept,rejected:d.selected.length-kept.length};
  });
  return {threshold:row.threshold,eligibleQuestions:eligible,precision:selected?truePositives/selected:null,
    recallEligible:goldEligible?truePositives/goldEligible:null,semanticRecallAll:goldAll?truePositives/goldAll:null,
    truePositives,falsePositives:selected-truePositives,falseEmpty,relevantSkipped,details};
});
const report={sourceRun:38092106914,sourceSha:"b4bf229badfd7eb56a303b36159cc4344a85cbe2",label:"Censored post-hoc compatibility diagnostic on OLD v1 distances; NOT new v2 quality",
  baseline:artifact.results.map(({details,...r}:any)=>r),providerLatency:artifact.latency,providerUsage:artifact.usage,rows,
  limitations:["Only stored top-5 distances available; rejected candidates cannot be replaced or reranked","New source/query projection changes embeddings; these OLD distances cannot validate v2 thresholds","Lexical fallback remains; semanticRecallAll is not end-to-end recall","Rules motivated by calibration examples; independent holdout and paid v2 evaluation still required"]};
await mkdir('work/issue5-calibration',{recursive:true});await writeFile('work/issue5-calibration/censored-diagnostic.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(rows.map(({details,...r}:any)=>r),null,2));
