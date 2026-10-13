/** Actual Next/Auth/PostgREST/PG17 sequence, synthetic-only; no provider key. */
import { readFile, writeFile } from 'node:fs/promises';
import { createClient } from '@supabase/supabase-js';
const dir='work/real-smoke',keys=JSON.parse(await readFile(dir+'/keys.json','utf8')),users=JSON.parse(await readFile(dir+'/auth-fixtures.json','utf8')),fixtures=JSON.parse(await readFile(dir+'/fixtures.json','utf8'));
const checks:Array<{name:string;passed:boolean;latencyMs?:number}>=[];
function verify(name:string,ok:boolean){checks.push({name,passed:ok});if(!ok)throw Error('followup_check_failed:'+name);}
for(const [label,port] of [['standard',3000],['vip',3001]] as const){
 const f=fixtures[label],other=fixtures[label==='standard'?'vip':'standard'];
 const sdk=createClient('http://127.0.0.1:54321',keys.anon,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+users[label].aal2Token}}});
 const balance=async()=>{const r=await sdk.rpc('get_assistant_balance',{p_organization_id:f.org});if(r.error)throw Error('local_balance_unavailable');return r.data;};
 const query=async(message:string,threadId:string|null=null,cookie=users[label].aal2Cookie,cameraId:string|null=null)=>{
  const response=await fetch('http://127.0.0.1:'+port+'/api/assistant/query',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify({message,threadId,fromDate:null,toDate:null,cameraId,siteId:null,ageGroup:null})});return{response,data:await response.json()};};
 const before=await balance();
 const first=await query('Resuma o que aconteceu nos últimos 30 minutos.');verify(label+'_summary_completed',first.response.status===200&&first.data.ok===true);
 const detail=await query('detalhe mais a sua resposta',first.data.threadId);verify(label+'_detail_same_thread',detail.response.status===200&&detail.data.threadId===first.data.threadId);
 verify(label+'_detail_retained_evidence',detail.data.evidence.length===2&&detail.data.evidence.every((event:any)=>f.followupEvents.slice(0,2).includes(event.id)));
 verify(label+'_detail_grounded',detail.data.assistantMessage.content.includes('Detalhamento')&&detail.data.assistantMessage.content.includes('amostra'));
 const camera=await query('e na câmera Entrada sintética?',first.data.threadId);verify(label+'_camera_completed',camera.response.status===200&&camera.data.threadId===first.data.threadId);
 const messages=await sdk.from('assistant_messages').select('query_plan').eq('organization_id',f.org).eq('thread_id',first.data.threadId).eq('role','assistant').order('created_at');
 const plans=(messages.data??[]).map(row=>row.query_plan);
 verify(label+'_precise_window_preserved',plans.length===3&&plans.every(plan=>plan.executionWindowIsExact===true&&JSON.stringify(plan.executionWindow)===JSON.stringify(plans[0].executionWindow))&&Date.parse(plans[0].executionWindow.toIso)-Date.parse(plans[0].executionWindow.fromIso)===1800000);
 verify(label+'_camera_filter_preserved',plans[2].operations.every((op:any)=>op.cameraId===f.cam));
 const narrowed=await query('e só nos últimos 5 minutos?',first.data.threadId);verify(label+'_minute_refinement_completed',narrowed.response.status===200);
 const saved=await sdk.from('assistant_messages').select('query_plan').eq('organization_id',f.org).eq('thread_id',first.data.threadId).eq('role','assistant').order('created_at',{ascending:false}).limit(1);
 const narrowWindow=saved.data?.[0]?.query_plan.executionWindow;
 verify(label+'_minute_refinement_frozen_and_narrow',Boolean(narrowWindow)&&narrowWindow.toIso===plans[0].executionWindow.toIso&&Date.parse(narrowWindow.toIso)-Date.parse(narrowWindow.fromIso)===300000);
 for(const message of ['e na câmera Entrada sintética com crianças?','e na câmera Entrada sintética nos últimos 5 minutos?']){
  const qualified=await query(message,first.data.threadId);verify(label+'_qualified_camera_not_silently_broadened_'+message.includes('crianças'),qualified.response.status===422);
 }
 const after=await balance();verify(label+'_only_completed_answers_charged',after.includedUsed-before.includedUsed===4);
 const missing=await query('explique melhor');verify(label+'_no_context_clear_message',missing.response.status===422&&missing.data.error==='assistant_clarification_required'&&typeof missing.data.message==='string');
 const foreign=await query('e naquela câmera?',first.data.threadId,users[label].aal2Cookie,other.cam);verify(label+'_foreign_camera_rejected',foreign.response.status===400);
 const unauthorized=await query('detalhe mais',first.data.threadId,users[label].aal1Cookie);verify(label+'_mfa_not_bypassed',!unauthorized.data.ok);
 const otherThread=await query('detalhe mais',first.data.threadId,users[label==='standard'?'vip':'standard'].aal2Cookie);verify(label+'_foreign_thread_rejected',otherThread.response.status===404&&!otherThread.data.ok);
 const unchanged=await balance();verify(label+'_failed_requests_not_charged',unchanged.includedUsed===after.includedUsed&&unchanged.includedReserved===0);

}

for(const [label,port] of [['standard',3000],['vip',3001]] as const){
 const f=fixtures[label],sdk=createClient('http://127.0.0.1:54321',keys.anon,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+users[label].aal2Token}}});
 const balance=async()=>{const r=await sdk.rpc('get_assistant_balance',{p_organization_id:f.org});if(r.error)throw Error('local_balance_unavailable');return r.data;};
 const after=await balance();
 const query=async(message:string)=>{const response=await fetch('http://127.0.0.1:'+port+'/api/assistant/query',{method:'POST',headers:{'content-type':'application/json',cookie:users[label].aal2Cookie},body:JSON.stringify({message,threadId:null,fromDate:null,toDate:null,cameraId:null,siteId:null,ageGroup:null})});return{response,data:await response.json()};};
 let limited=false;
 for(let attempt=0;attempt<18;attempt++){const r=await query('detalhe mais');if(r.response.status===429){limited=Boolean(r.response.headers.get('retry-after'));break;}verify(label+'_clarification_no_charge_'+attempt,r.response.status===422);}
 verify(label+'_rate_limit_preserved',limited);
 const final=await balance();verify(label+'_rate_limit_no_charge',final.includedUsed===after.includedUsed&&final.includedReserved===0);
}
await writeFile(dir+'/followup-report.json',JSON.stringify({syntheticOnly:true,realServices:true,paidCalls:0,checks},null,2)+'\n');console.log('Actual Standard/VIP follow-up '+checks.length+' checks passed.');
