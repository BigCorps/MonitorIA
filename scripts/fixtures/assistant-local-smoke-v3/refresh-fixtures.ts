import {createClient} from '@supabase/supabase-js';import {createServerClient} from '@supabase/ssr';
import {readFile,writeFile,chmod} from 'node:fs/promises';import {createHmac} from 'node:crypto';
const dir='work/real-smoke',keys=JSON.parse(await readFile(dir+'/keys.json','utf8')),users=JSON.parse(await readFile(dir+'/auth-fixtures.json','utf8')),url='http://127.0.0.1:54321';
function totp(s:string){let bits='';for(const c of s.replace(/=+$/,''))bits+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c.toUpperCase()).toString(2).padStart(5,'0');const key=Buffer.from((bits.match(/.{8}/g)??[]).map(x=>parseInt(x,2))),counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));const h=createHmac('sha1',key).update(counter).digest();return ((h.readUInt32BE(h[19]&15)&0x7fffffff)%1000000).toString().padStart(6,'0');}
async function cookie(session:any){const jar:Record<string,string>={};const sdk=createServerClient(url,keys.anon,{cookies:{getAll:()=>[],setAll:xs=>xs.forEach(x=>jar[x.name]=x.value)}});const s=await sdk.auth.setSession(session);if(s.error)throw new Error('cookie_failed');return Object.entries(jar).map(([k,v])=>k+'='+v).join('; ');}
for(const [label,u] of Object.entries(users) as any){
 const client=createClient(url,keys.anon,{auth:{persistSession:false,autoRefreshToken:false}}),login=await client.auth.signInWithPassword({email:u.email,password:u.password});if(login.error)throw new Error('signin_failed');
 const aal1=login.data.session!;u.aal1Token=aal1.access_token;u.aal1Cookie=await cookie(aal1);
 const verify=await client.auth.mfa.challengeAndVerify({factorId:u.factorId,code:totp(u.factorSecret)});if(verify.error)throw new Error('totp_failed:'+verify.error.code);
 const session=(await client.auth.getSession()).data.session!;u.expiredToken??=u.aal2Token;u.aal2Token=session.access_token;u.aal2Cookie=await cookie(session);
 const claims=JSON.parse(Buffer.from(session.access_token.split('.')[1],'base64url').toString());if(claims.aal!=='aal2')throw new Error('aal2_required');
}
await writeFile(dir+'/auth-fixtures.json',JSON.stringify(users));await chmod(dir+'/auth-fixtures.json',0o600);
console.log('Fresh real AAL1/AAL2 sessions; original expired JWT and valid refresh cookie retained for assertions.');
