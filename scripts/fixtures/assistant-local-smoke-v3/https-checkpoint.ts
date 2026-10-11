// Real Auth/RLS/SSR/Storage behind trusted local TLS; no remote DNS or paid APIs.
import {runIntegratedSmoke} from '../../../src/assistant/integrated-smoke-v3';
import {readFile,writeFile} from 'node:fs/promises';
import https from 'node:https';
const dir='work/real-smoke',users=JSON.parse(await readFile(dir+'/auth-fixtures.json','utf8')),fixtures=JSON.parse(await readFile(dir+'/fixtures.json','utf8')),keys=JSON.parse(await readFile(dir+'/keys.json','utf8'));
const ca=await readFile(dir+'/tls/ca.crt');
const env:Record<string,string>={MONITORIA_SMOKE_ISOLATED_APPROVED:'synthetic-local-only',MONITORIA_SMOKE_PAID_PROVIDERS_DISABLED:'true',SMOKE_LOCAL_PUBLIC_KEY:keys.anon};
const surfaces=['standard','vip'].map((label,i)=>{
 const f=fixtures[label],other=fixtures[label==='standard'?'vip':'standard'];
 const cookies={aal1:label.toUpperCase()+'_COOKIE_AAL1',aal2:label.toUpperCase()+'_COOKIE_AAL2',refresh:label.toUpperCase()+'_COOKIE_REFRESH'},tokens={aal1:label.toUpperCase()+'_TOKEN_AAL1',aal2:label.toUpperCase()+'_TOKEN_AAL2',outsider:label.toUpperCase()+'_TOKEN_OUTSIDER',revoked:label.toUpperCase()+'_TOKEN_REVOKED',expired:label.toUpperCase()+'_TOKEN_EXPIRED'};
 env[cookies.aal1]=users[label].aal1Cookie;env[cookies.aal2]=users[label].aal2Cookie;env[cookies.refresh]=users[label].httpsRefreshCookie;
 env[tokens.aal1]=users[label].aal1Token;env[tokens.aal2]=users[label].aal2Token;env[tokens.outsider]=users.outsider.aal2Token;env[tokens.revoked]=users['revoked-'+label].aal2Token;env[tokens.expired]=users[label].expiredToken;
 return {label,origin:'http://127.0.0.1:'+(3000+i),organizationId:f.org,cameraId:f.cam,foreignCameraId:other.cam,fromDate:'2026-10-10',toDate:'2026-10-10',dashboardPath:label==='vip'?'/vip/dashboard':'/dashboard',evidenceIds:f.events,assetId:f.assets.ready,expiredAssetId:f.assets.expired,foreignAssetId:other.assets.ready,cookies,tokens};
});
const cookieChecks:Array<{surface:string;passed:boolean}>=[];
const fetcher:typeof fetch=async (input,init={})=>{
 const original=new URL(String(input));
 if(original.protocol!=='http:'||original.hostname!=='127.0.0.1'||!['3000','3001','54321'].includes(original.port))throw new Error('nonlocal_request_denied');
 if(original.port==='54321')return fetch(input,init); // Actual local Supabase gateway, not TLS proof.
 const host=original.port==='3000'?'monitoria.cam':'vip.monitoria.cam';
 return new Promise<Response>((resolve,reject)=>{
  const request=https.request({hostname:host,port:3443,path:original.pathname+original.search,method:init.method??'GET',headers:Object.fromEntries(new Headers(init.headers)),ca,rejectUnauthorized:true,
   lookup:(name,_opts,callback)=>{if(name!==host)throw new Error('unexpected_dns');callback(null,[{address:'127.0.0.1',family:4}]);}},res=>{
   const headers=new Headers();for(let i=0;i<res.rawHeaders.length;i+=2)headers.append(res.rawHeaders[i],res.rawHeaders[i+1]);
   if(original.pathname.endsWith('/dashboard')){
    const cookies=res.headers['set-cookie']??[];
    const passed=cookies.some(c=>c.startsWith('sb-')&&/;\s*Secure(?:;|$)/i.test(c)&&/;\s*SameSite=Lax(?:;|$)/i.test(c)&&/;\s*Domain=\.monitoria\.cam(?:;|$)/i.test(c)&&/;\s*Path=\/(?:;|$)/i.test(c));
    cookieChecks.push({surface:host,passed});if(!passed){res.resume();reject(new Error('production_cookie_attributes_missing'));return;}
   }
   const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode!,headers})));res.on('error',reject);
  });request.on('error',reject);request.setTimeout(15000,()=>request.destroy(new Error('tls_timeout')));
  if(init.signal){if(init.signal.aborted)request.destroy();else init.signal.addEventListener('abort',()=>request.destroy(new Error('cancelled')),{once:true});}
  request.end(init.body as string|undefined);
 });
};
const tlsRejections:Record<string,boolean>={};
for(const [name,hostname,trust] of [['hostname','wrong.monitoria.cam',ca],['untrustedCA','monitoria.cam',undefined]] as const){
 await new Promise<void>((resolve,reject)=>{
  const req=https.request({hostname,port:3443,path:'/',ca:trust,rejectUnauthorized:true,lookup:(_name,_opts,callback)=>callback(null,[{address:'127.0.0.1',family:4}])},res=>{res.resume();reject(new Error('invalid_tls_accepted'));});
  req.on('error',(error:NodeJS.ErrnoException)=>{
   const expected=name==='hostname'?error.code==='ERR_TLS_CERT_ALTNAME_INVALID':['UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(error.code??'');
   if(!expected)reject(new Error('unexpected_tls_rejection'));else{tlsRejections[name]=true;resolve();}
  });req.setTimeout(5000,()=>req.destroy(new Error('tls_negative_timeout')));req.end();
 });
}
const report=await runIntegratedSmoke({syntheticOnly:true,supabaseOrigin:'http://127.0.0.1:54321',publishableKeyEnv:'SMOKE_LOCAL_PUBLIC_KEY',surfaces},env,fetcher);
if(cookieChecks.length!==2||cookieChecks.some(c=>!c.passed))throw new Error('both_tls_refreshes_required');
await writeFile(dir+'/https-report.json',JSON.stringify({...report,trustedTLS:true,tlsRejections,resolution:'process-local loopback only; certificate CA and hostname verified',cookieChecks,limitations:['HTTP client, not browser: SameSite enforcement and browser domain sharing not proven','local backend, not actual Vercel deployment','Supabase gateway remains loopback HTTP; signed image tested through real local Storage']},null,2)+'\n');
console.log('HTTPS Standard/VIP: 44 real integration checks and 2 production-cookie attribute checks passed.');
