/** Actual old/new PostgREST and Next requests; synthetic tenants, OFF, no provider. */
import {readFile,writeFile} from 'node:fs/promises';
import {createClient} from '@supabase/supabase-js';
import {executeAssistantPlanV2} from '../../../src/assistant/executor-v2';
import {planDeterministicallyV2} from '../../../src/assistant/deterministic-v2';
import {AssistantScopedSearchUnavailableError,SCOPED_SEARCH_UNAVAILABLE,SCOPED_SEARCH_UNAVAILABLE_MESSAGE} from '../../../src/assistant/search-compatibility-v3';
const mode=process.argv[2];if(mode!=='old'&&mode!=='v3')throw new Error('local_schema_mode_required');
process.env.MONITORIA_ASSISTANT_HYBRID_V3_ENABLED='false';
const dir='work/real-smoke',keys=JSON.parse(await readFile(dir+'/keys.json','utf8')),users=JSON.parse(await readFile(dir+'/auth-fixtures.json','utf8')),fixtures=JSON.parse(await readFile(dir+'/fixtures.json','utf8'));
const admin=createClient('http://127.0.0.1:54321',keys.service,{auth:{persistSession:false,autoRefreshToken:false}});
const checks:Array<{name:string;passed:boolean}>=[];
function verify(name:string,ok:boolean){checks.push({name,passed:ok});if(!ok)throw new Error('local_compatibility_check_failed:'+name);}
async function persisted(org:string){const counts=await Promise.all(['assistant_messages','assistant_threads'].map(async table=>{const r=await admin.from(table).select('id',{head:true,count:'exact'}).eq('organization_id',org);if(r.error)throw new Error('local_count_failed');return r.count;}));return JSON.stringify(counts);}
for(const [label,port] of [['standard',3000],['vip',3001]] as const){
 const f=fixtures[label],sdk=createClient('http://127.0.0.1:54321',keys.anon,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+users[label].aal2Token}}});
 const body={threadId:null,fromDate:'2026-10-10',toDate:'2026-10-10',cameraId:f.cam,siteId:f.site,ageGroup:null};
 let existingThread:string|null=null;
 const send=(message:string,cookie=users[label].aal2Cookie,threadId:string|null=null)=>fetch('http://127.0.0.1:'+port+'/api/assistant/query',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({...body,threadId,message})});
 // Existing lexical and unqualified structured searches must work on either schema.
 for(const [name,message,indexes] of [['lexical','Encontre piano',[2,4,5,6]],['quoted','Mostre eventos com "piano no balcão"',[2]],['child','Mostre crianças',[4,8]],['adult','Mostre adultos',[6]]] as const){
  const response=await send(message),data=await response.json(),expected=indexes.map(i=>f.events[i]),ids=(data.evidence??[]).map((e:any)=>e.id);
  verify(label+'_'+name,response.status===200&&data.ok===true&&ids.length===expected.length&&ids.every((id:string)=>expected.includes(id)));
  if(name==='lexical')existingThread=data.threadId;
 }
 const scopedArgs={p_organization_id:f.org,p_from:'2026-10-10T00:00Z',p_to:'2026-10-11T00:00Z',p_camera_id:f.cam,p_site_id:f.site,p_zone_id:f.zone,p_event_types:['person_entered'],p_after_confirmed_closing:true,p_requires_review:null,p_apparent_age_group:'child',p_limit:5,p_query:'piano',p_embedding:null,p_semantic_query:null};
 const {p_query,p_embedding,p_semantic_query,...legacyArgs}=scopedArgs;
 const legacyStructured=await sdk.rpc('assistant_structured_event_search_v3',legacyArgs);
 verify(label+'_legacy_structured_all_filters',!legacyStructured.error&&legacyStructured.data.events.length===1&&legacyStructured.data.events[0].id===f.events[4]);
 let scoped=await sdk.rpc('assistant_hybrid_event_search_v3',scopedArgs);
 // After local DDL, wait only for PostgREST's asynchronous cache reload.
 if(mode==='v3')for(let i=0;scoped.error?.code==='PGRST202'&&i<50;i++){await new Promise(resolve=>setTimeout(resolve,100));scoped=await sdk.rpc('assistant_hybrid_event_search_v3',scopedArgs);}
 verify(label+'_real_rpc_schema',mode==='old'?scoped.error?.code==='PGRST202':!scoped.error&&scoped.data.events.length===1&&scoped.data.events[0].id===f.events[4]);
 const base=planDeterministicallyV2({message:'Mostre crianças com piano',currentDate:'2026-10-10',timezone:'UTC',selectedFrom:null,selectedTo:null,selectedCameraId:f.cam,selectedSiteId:f.site,directory:{sites:[],cameras:[],zones:[],visualEntities:[],processes:[]},history:[]}).plan;
 const operation={...base.operations[0],cameraId:f.cam,siteId:f.site,zoneId:f.zone,eventTypes:['person_entered'],afterConfirmedClosing:true};
 const calls:string[]=[];const executorClient={rpc(name:string,args:any){calls.push(name);return sdk.rpc(name,args);}};
 try {
  const result=await executeAssistantPlanV2({supabase:executorClient,organizationId:f.org,plan:{...base,operations:[operation]},fromIso:scopedArgs.p_from,toIso:scopedArgs.p_to,compareFromIso:null,compareToIso:null});
  verify(label+'_executor_all_filters',mode==='v3'&&result.candidateEvidenceIds.length===1&&result.candidateEvidenceIds[0]===f.events[4]);
 }catch(error){verify(label+'_executor_all_filters',mode==='old'&&error instanceof AssistantScopedSearchUnavailableError);}
 verify(label+'_no_broadened_fallback',!calls.includes('assistant_structured_event_search_v3')&&!calls.includes('assistant_hybrid_rollout_v3'));
 for(const [name,message,expected] of [['qualified','Mostre crianças com piano',[4]],['compound_partial','Encontre piano e depois mostre crianças com piano',[2,4,5,6]]] as const){
  const before=await persisted(f.org),response=await send(message),data=await response.json();
  if(mode==='old'){
   verify(label+'_'+name+'_explicit_unavailable',response.status===503&&data.ok===false&&data.error===SCOPED_SEARCH_UNAVAILABLE&&data.message===SCOPED_SEARCH_UNAVAILABLE_MESSAGE&&response.headers.get('cache-control')==='no-store'&&!data.evidence&&!data.assistantMessage);
   verify(label+'_'+name+'_no_partial_persistence',await persisted(f.org)===before);
  }else{
   const ids=(data.evidence??[]).map((e:any)=>e.id),wanted=expected.map(i=>f.events[i]);
   verify(label+'_'+name+'_installed',response.status===200&&data.ok===true&&ids.length===wanted.length&&ids.every((id:string)=>wanted.includes(id)));
  }
 }
 const historyBefore=await persisted(f.org),historyResponse=await send('Mostre crianças com piano',users[label].aal2Cookie,existingThread),historyData=await historyResponse.json();
 if(mode==='old'){
  verify(label+'_existing_thread_unavailable',historyResponse.status===503&&historyData.error===SCOPED_SEARCH_UNAVAILABLE&&!historyData.evidence&&!historyData.assistantMessage);
  const thread=await admin.from('assistant_threads').select('id').eq('id',existingThread!).single();
  verify(label+'_existing_history_preserved',!thread.error&&await persisted(f.org)===historyBefore);
 }else verify(label+'_existing_thread_installed',historyResponse.status===200&&historyData.ok===true&&historyData.threadId===existingThread&&historyData.evidence.length===1&&historyData.evidence[0].id===f.events[4]);
 const denied=await send('Mostre crianças com piano',users[label].aal1Cookie),data=await denied.json();
 verify(label+'_mfa_not_capability',denied.status!==200&&data.error!==SCOPED_SEARCH_UNAVAILABLE&&!data.evidence&&!data.assistantMessage);
}
await writeFile(dir+'/compatibility-'+mode+'-report.json',JSON.stringify({syntheticOnly:true,realServices:true,schemaMigrations:mode==='old'?153:156,flagsOff:true,paidCalls:0,checks},null,2)+'\n');
console.log('Actual '+mode+' schema compatibility '+checks.length+' checks passed.');
