import {createClient} from '@supabase/supabase-js';import {readFile,writeFile} from 'node:fs/promises';
const dir='work/real-smoke',keys=JSON.parse(await readFile(dir+'/keys.json','utf8')),users=JSON.parse(await readFile(dir+'/auth-fixtures.json','utf8')),fixtures=JSON.parse(await readFile(dir+'/fixtures.json','utf8'));
const checks:any[]=[];const verify=(name:string,ok:boolean)=>{checks.push({name,passed:ok});if(!ok)throw new Error('direct_storage_check_failed:'+name);};
const sdk=(token?:string)=>createClient('http://127.0.0.1:54321',keys.anon,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:token?{Authorization:'Bearer '+token}:{}}});
for(const label of ['standard','vip']){
 const f=fixtures[label],other=fixtures[label==='standard'?'vip':'standard'];
 for(const [kind,token,org,allowed] of [['aal2',users[label].aal2Token,f.org,true],['aal1',users[label].aal1Token,f.org,false],['outsider',users.outsider.aal2Token,f.org,false],['foreign',users[label].aal2Token,other.org,false],['anonymous',undefined,f.org,false]] as const){
  const client=sdk(token),download=await client.storage.from('event-keyframes').download(org+'/synthetic-ready.png');verify(label+'_direct_download_'+kind,allowed?Boolean(download.data)&&!download.error:Boolean(download.error)&&!download.data);
  const list=await client.storage.from('event-keyframes').list(org);verify(label+'_direct_list_'+kind,allowed?list.data?.some(x=>x.name==='synthetic-ready.png')===true:!list.data?.length);
 }
 const own=sdk(users[label].aal2Token),expired=await own.storage.from('event-keyframes').download(f.org+'/synthetic-expired.png');verify(label+'_expired_direct_download_denied',Boolean(expired.error)&&!expired.data);
 for(const ttl of [300,31536000]){const sign=await own.storage.from('event-keyframes').createSignedUrl(f.org+'/synthetic-ready.png',ttl);verify(label+'_user_sign_'+ttl+'_denied',Boolean(sign.error)&&!sign.data?.signedUrl);}
 const many=await own.storage.from('event-keyframes').createSignedUrls([f.org+'/synthetic-ready.png'],31536000);verify(label+'_user_sign_many_long_ttl_denied',Boolean(many.error)||!many.data?.some(x=>x.signedUrl));
}
await writeFile(dir+'/direct-storage-report.json',JSON.stringify({syntheticOnly:true,realStorage:true,checks},null,2)+'\n');console.log('Actual private Storage '+checks.length+' positive/negative checks passed; no signed URLs or tokens recorded.');
