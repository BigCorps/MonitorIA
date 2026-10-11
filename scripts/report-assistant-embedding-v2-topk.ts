/** Offline reanalysis of the stored v2 top-5 artifact. No key, client or provider. */
import { readFile,writeFile,mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { semanticCompatible } from "../src/assistant/semantic-compatibility-v3";
import { relevanceMetrics } from "../src/assistant/relevance-metrics-v3";
const path=process.argv[2];if(!path)throw new Error("synthetic_v2_artifact_required");
const bytes=await readFile(path),artifact=JSON.parse(bytes.toString());
if(artifact.textVersion!==2||artifact.scenes!==32||artifact.questions!==64)throw new Error("unexpected_v2_artifact");
const fixture=JSON.parse(await readFile('test/fixtures/assistant-semantic-relevance-v2.json','utf8'));
const affected=artifact.results.filter((r:any)=>r.mode==='controlledProjectionV2Compatible'&&r.threshold===.35&&r.split!=='all').flatMap((r:any)=>r.details.flatMap((q:any)=>{
  const removed=(q.selected??[]).filter((x:any)=>!semanticCompatible(q.question,fixture.scenes.find((s:any)=>s.id===x.id),fixture.questions.find((x:any)=>x.text===q.question)?.age??null));
  return removed.length?[{split:r.split,question:q.question,storedCount:q.selected.length,removed:removed.map((x:any)=>x.id)}]:[];
}));
const rankingCensored=affected.some((q:any)=>q.storedCount>=5);
const report={sourceRun:38103513832,sourceSha:'06b2363d0bec36b55be7d37d53d890c3381f250a',artifactSha256:createHash('sha256').update(bytes).digest('hex'),
  label:'Original v2 golds and stored selections unchanged; capacity-normalized recall is additional, not full recall',
  metrics:artifact.results.map((row:any)=>({mode:row.mode,split:row.split,threshold:row.threshold,
    ...relevanceMetrics(row.details.map((q:any)=>({expected:q.expected,selected:q.selected?.map((x:any)=>x.id)??[],skipped:q.semanticSkipped})),5)})),
  filteredTop5Diagnostic:{censored:rankingCensored,noRefill:true,affected,metrics:artifact.results.filter((row:any)=>row.mode==='controlledProjectionV2Compatible'&&row.threshold===.35).map((row:any)=>({split:row.split,...relevanceMetrics(row.details.map((q:any)=>({expected:q.expected,skipped:q.semanticSkipped,selected:(q.selected??[]).filter((candidate:any)=>semanticCompatible(q.question,fixture.scenes.find((s:any)=>s.id===candidate.id),fixture.questions.find((x:any)=>x.text===q.question)?.age??null)).map((x:any)=>x.id)})),5)})),limitation:'Fixed original projections/distances and monotone compatibility exclusion. All changed stored lists have <5 items, so none need unseen refill at threshold 0.35. This is offline replay, not a new end-to-end or production measurement; recall@12 still unavailable.'},
  recallAt12:null,limitations:['Artifact stores only top-5: cannot reconstruct recall@12 or infer unrecorded ranks without new vectors; no paid calls made',
    'Capacity normalization does not change precision, full recall, gold labels or measured ranking; skipped positives remain in semanticRecallAll',
    'Car-entered-area vs location-at-entrance and box-removed-from-counter vs presence-at-counter remain documented original-label ambiguities']};
await mkdir('work/issue5-v2',{recursive:true});await writeFile('work/issue5-v2/topk-report.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report.metrics.filter((r:any)=>r.mode==='controlledProjectionV2Compatible'&&r.threshold===.35),null,2));
