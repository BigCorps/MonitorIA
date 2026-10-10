import test from "node:test";
import assert from "node:assert/strict";
import { createHybridSearchV3, type HybridScope } from "../src/assistant/hybrid-search-v3";
import { planDeterministicallyV2 } from "../src/assistant/deterministic-v2";
import { sanitizeAssistantScope } from "../src/assistant/scope-v3";
import { evidenceMatches, evidenceMatchLabel, parseEvidenceMatches } from "../src/assistant/evidence-presentation-v3";
import { assistantQueryMetrics } from "../src/assistant/telemetry-v3";
import { executeAssistantPlanV2 } from "../src/assistant/executor-v2";
import type { AssistantDirectoryV2 } from "../src/assistant/v2-contracts";
import { expandLexicalQueryV3 } from "../src/assistant/lexical-v3";
import { backfillPlan } from "../scripts/assistant-backfill-v3";
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const directory:AssistantDirectoryV2={sites:[{id:id(1),name:'Centro',timezone:'America/Sao_Paulo'},{id:id(2),name:'Outra',timezone:'America/Sao_Paulo'}],
  cameras:[{id:id(3),siteId:id(1),name:'Entrada',sourceKind:'live_camera'},{id:id(4),siteId:id(2),name:'Estoque',sourceKind:'live_camera'}],
  zones:[{id:id(5),cameraId:id(3),siteId:id(1),name:'Área Restrita',zoneType:'restricted',description:'',personRoleHint:null}],visualEntities:[],processes:[]};
const plan=(message:string,history:any[]=[])=>planDeterministicallyV2({message,history,currentDate:'2026-10-10',timezone:'America/Sao_Paulo',directory,
  selectedFrom:null,selectedTo:null,selectedCameraId:null,selectedSiteId:null}).plan;
const base=plan('Mostre pacotes ontem');
const op={...base.operations[0],kind:'search_events' as const,aggregation:'list' as const};
const scope:HybridScope={organizationId:id(1),from:'2026-10-09',to:'2026-10-10',query:'pacote',cameraId:id(3),siteId:id(1),operation:op,limit:12};
const lexical={events:[{id:id(10),matchType:'lexical'}],total:null,totalIsExact:false,returnedCount:1,embeddingCoverage:1};
const embed=async()=>({vectors:[Array.from({length:768},(_,i)=>i===0?1:0)],tokens:5,costUsd:0.0000001});

test('semantic deadline preserves validated lexical result only after current authorization',async()=>{
  for(const kind of ['transport','database']) {
    let calls=0;let checks=0;
    const search=createHybridSearchV3(async()=>{
      if(++calls===1)return {data:lexical,error:null};
      if(kind==='transport')throw new DOMException('deadline','TimeoutError');
      return {data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}};
    },embed,async org=>{assert.equal(org,id(1));checks++;return true;});
    const result=await search(scope);assert.equal(checks,1);assert.deepEqual(result?.result.events,lexical.events);
    assert.equal(result?.telemetry.fallback,'semantic_timeout');assert.equal(result?.result.total,null);
  }
});
test('denial, arbitrary SQL failure, cancellation, invalid output and failed reauthorization never degrade',async()=>{
  for(const second of [
    {data:null,error:{code:'42501',message:'not_authorized'}},
    {data:null,error:{code:'57014',message:'canceling statement due to user request'}},
    {data:null,error:{code:'XX000',message:'private'}},
    {data:{error:'not_authorized'},error:null},
  ]) {
    let calls=0;await assert.rejects(createHybridSearchV3(async()=>++calls===1?{data:lexical,error:null}:second,embed,async()=>true)(scope));
  }
  for(const recheck of [undefined,async()=>false,async()=>{throw new Error('denied');}]) {
    let calls=0;await assert.rejects(createHybridSearchV3(async()=>{if(++calls===1)return {data:lexical,error:null};throw new DOMException('deadline','TimeoutError');},embed,recheck)(scope));
  }
});
test('hard scopes are rejected rather than broadened, including incompatible zone/date/classes',()=>{
  assert.throws(()=>sanitizeAssistantScope(base,directory,id(99),null),/scope_invalid/);
  assert.throws(()=>sanitizeAssistantScope(base,directory,id(3),id(2)),/scope_invalid/);
  for(const patch of [{zoneId:id(99)},{zoneId:id(5),cameraId:id(4)},{fromDate:'2026-02-30'},
    {fromDate:'2026-10-10',toDate:'2026-10-09'},{kind:'period_summary' as const,zoneId:id(5)}]) {
    assert.throws(()=>sanitizeAssistantScope({...base,operations:[{...op,...patch}]},directory,null,null));
  }
});
test('explicit follow-up subjects override prior classes; scope/time remain contextual',()=>{
  const previous=plan('Mostre crianças na câmera Entrada ontem');const history=[{role:'user',content:'Mostre crianças na câmera Entrada ontem'}, {role:'assistant',content:'feito',plan:previous}];
  const adult=plan('Mostre só adultos',history);assert.equal(adult.operations[0].apparentAgeGroup,'adult');assert.equal(adult.operations[0].cameraId,id(3));
  const packages=plan('Mostre só pacotes',history);assert.equal(packages.operations[0].apparentAgeGroup,null);assert.match(packages.operations[0].query??packages.legacyPlan.query,/pacot/);
  const week=plan('E na semana anterior?',history);assert.equal(week.operations[0].apparentAgeGroup,'child');assert.equal(week.operations[0].fromDate,'2026-09-28');
  assert.equal(week.operations[0].toDate,'2026-10-04');
});
test('composite people/delivery/important retrieval uses independent terms and periods without synthetic-only type narrowing',()=>{
  const p=plan('Quantas pessoas apareceram ontem, houve entregas hoje e quais foram os acontecimentos importantes?');
  const people=p.operations.find(op=>op.kind==='period_summary'&&op.metric==='people')!;
  const delivery=p.operations.find(op=>op.subject==='Entregas')!;
  const important=p.operations.find(op=>op.subject==='Acontecimentos importantes')!;
  assert.ok(people&&delivery&&important);assert.equal(people.fromDate,'2026-10-09');assert.equal(delivery.fromDate,'2026-10-10');
  assert.ok(!delivery.eventTypes.length);assert.match(delivery.query!,/OR/);assert.equal(important.query,'@important');
});
test('match provenance stays per message and never changes into visual confidence',()=>{
  const data={operationResults:{a:{events:[{id:id(10),matchType:'semantic'}]}}};
  const match=evidenceMatches(data,[{id:'a',apparentAgeGroup:null}]);assert.match(evidenceMatchLabel(match[id(10)])!,/correspondência/);
  assert.doesNotMatch(evidenceMatchLabel(match[id(10)])!,/confirma/);
  assert.deepEqual(parseEvidenceMatches({[id(10)]:{matchType:'hacked',basis:'confirmed'}}),{});
});
test('telemetry carries only known categories and aggregate numbers',()=>{
  const metrics=assistantQueryMetrics({elapsedMs:42,categories:['search_events','customer private question'],coverage:'private',
    hybrid:[{returnedCount:0,fallback:'semantic_timeout',question:'private'}],costUsd:NaN});
  assert.equal(metrics.semanticTimeout,1);assert.equal(metrics.noResult,1);assert.equal(metrics.estimatedCostUsd,0);
  assert.doesNotMatch(JSON.stringify(metrics),/private|question/);
});
test('people OFF never calls missing new RPC; global cancellation cannot return stale success',async()=>{
  const old=process.env.MONITORIA_ASSISTANT_HYBRID_V3_ENABLED;delete process.env.MONITORIA_ASSISTANT_HYBRID_V3_ENABLED;
  try {
    const calls:string[]=[];const supabase={rpc(name:string){calls.push(name);return Promise.resolve({data:{dataState:'AVAILABLE'},error:null});}};
    const input={supabase,organizationId:id(1),plan:plan('Quantas pessoas apareceram ontem?'),fromIso:'2026-10-09',toIso:'2026-10-10',compareFromIso:null,compareToIso:null};
    const result=await executeAssistantPlanV2(input);assert.ok(!calls.includes('assistant_people_appearances_v3'));
    assert.equal((Object.values(result.retrievedData.operationResults as any)[0] as any).available,false);
    await assert.rejects(executeAssistantPlanV2({...input,signal:AbortSignal.abort()}));
  }finally {if(old!==undefined)process.env.MONITORIA_ASSISTANT_HYBRID_V3_ENABLED=old;}
});
test('lexical synonyms never expand negation, quoted exact terms or composed predicates',()=>{
  assert.match(expandLexicalQueryV3('encomenda'),/OR/);
  for(const text of ['sem pacote','"pacote"','pacote na entrada','pacote OR caixa','-pacote']) assert.equal(expandLexicalQueryV3(text),text);
});
test('bounded backfill has a network-free default and rejects unapproved execution',()=>{
  const args=['--organization',id(1),'--from','2026-10-01T00:00:00Z','--to','2026-10-10T00:00:00Z'];
  assert.equal(backfillPlan(args).execute,false);
  assert.throws(()=>backfillPlan([...args,'--execute']));
  assert.throws(()=>backfillPlan([...args,'--max-events','5001']));
  assert.throws(()=>backfillPlan([...args,'--to','2026-10-09T00:00:00Z']));
});
test('age plus explicitly prefixed zone name remains scoped without treating age alone as a zone',()=>{
  for(const age of ['crianças','adultos']) {
    const p=plan(`Mostre ${age} na Área Restrita ontem`);
    assert.equal(p.operations[0].zoneId,id(5));
  }
  const ageDirectory={...directory,zones:[...directory.zones,{...directory.zones[0],id:id(6),name:'Crianças'}]};
  const p=planDeterministicallyV2({message:'Mostre crianças ontem',history:[],currentDate:'2026-10-10',timezone:'America/Sao_Paulo',directory:ageDirectory,
    selectedFrom:null,selectedTo:null,selectedCameraId:null,selectedSiteId:null}).plan;
  assert.equal(p.operations[0].zoneId,null);
});
