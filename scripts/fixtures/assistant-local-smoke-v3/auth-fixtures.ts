import {createClient} from '@supabase/supabase-js';
import {createServerClient} from '@supabase/ssr';
import {readFile,writeFile,chmod} from 'node:fs/promises';
import {createHmac,randomBytes} from 'node:crypto';
const dir='work/real-smoke',keys=JSON.parse(await readFile(dir+'/keys.json','utf8')),url='http://127.0.0.1:54321';
const admin=createClient(url,keys.service,{auth:{persistSession:false,autoRefreshToken:false}});
const clients:Record<string,any>={},users:Record<string,any>={};
function totp(secret:string){
 const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits='';for(const c of secret.replace(/=+$/,''))bits+=chars.indexOf(c.toUpperCase()).toString(2).padStart(5,'0');
 const key=Buffer.from((bits.match(/.{8}/g)??[]).map(x=>parseInt(x,2))),counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
 const digest=createHmac('sha1',key).update(counter).digest(),off=digest[19]&15;return ((digest.readUInt32BE(off)&0x7fffffff)%1_000_000).toString().padStart(6,'0');
}
async function cookie(session:any){
 const jar:Record<string,string>={};const client=createServerClient(url,keys.anon,{cookies:{getAll:()=>Object.entries(jar).map(([name,value])=>({name,value})),setAll:items=>items.forEach(x=>jar[x.name]=x.value)}});
 const {error}=await client.auth.setSession(session);if(error)throw new Error('local_cookie_creation_failed');
 return Object.entries(jar).map(([name,value])=>name+'='+value).join('; ');
}
for(const label of ['standard','vip','outsider','revoked-standard','revoked-vip']) {
 const email=label+'@synthetic.example.invalid',password=randomBytes(24).toString('hex');
 const created=await admin.auth.admin.createUser({email,password,email_confirm:true});if(created.error)throw new Error('local_user_creation_failed:'+created.error.code);
 const client=createClient(url,keys.anon,{auth:{persistSession:false,autoRefreshToken:false}});clients[label]=client;
 const signed=await client.auth.signInWithPassword({email,password});if(signed.error)throw new Error('local_signin_failed');
 const aal1=signed.data.session!;
 const enrolled=await client.auth.mfa.enroll({factorType:'totp',friendlyName:'synthetic-only'});if(enrolled.error||enrolled.data.type!=='totp')throw new Error('local_totp_enroll_failed');
 const verified=await client.auth.mfa.challengeAndVerify({factorId:enrolled.data.id,code:totp(enrolled.data.totp.secret)});if(verified.error)throw new Error('local_real_totp_verification_failed:'+verified.error.code);
 const session=(await client.auth.getSession()).data.session!;
 users[label]={id:created.data.user.id,email,password,factorId:enrolled.data.id,factorSecret:enrolled.data.totp.secret,
  aal1Token:aal1.access_token,aal2Token:session.access_token,aal1Cookie:await cookie(aal1),aal2Cookie:await cookie(session),refreshCookie:await cookie(session),session};
 const claims=JSON.parse(Buffer.from(session.access_token.split('.')[1],'base64url').toString());
 if(claims.aal!=='aal2')throw new Error('real_aal2_not_issued');
 // Independent real session reserved for the TLS refresh: never reuse the HTTP refresh token.
 const tlsClient=createClient(url,keys.anon,{auth:{persistSession:false,autoRefreshToken:false}});
 const tlsLogin=await tlsClient.auth.signInWithPassword({email,password});if(tlsLogin.error)throw new Error('tls_signin_failed');
 const tlsVerify=await tlsClient.auth.mfa.challengeAndVerify({factorId:enrolled.data.id,code:totp(enrolled.data.totp.secret)});if(tlsVerify.error)throw new Error('tls_totp_failed');
 users[label].httpsRefreshCookie=await cookie((await tlsClient.auth.getSession()).data.session!);
 console.log(label+': Auth-issued AAL1/AAL2, TOTP verified, cookie encoded by SSR SDK, TTL seconds='+ (claims.exp-Math.floor(Date.now()/1000)));
}
await writeFile(dir+'/auth-fixtures.json',JSON.stringify(users));await chmod(dir+'/auth-fixtures.json',0o600);
