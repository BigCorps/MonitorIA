import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {respondRubiVisitRange,type PlaybackGrant,type OpenRange,type AuthorizePlayback,type RubiPlaybackTarget} from "../src/pdv-legal/rubi-visit-r2-playback.ts";
import {visitObjectBinding,visitObjectKey,validatedRubiGet} from "../src/pdv-legal/rubi-visit-r2-contract.ts";
const now=1800000000000,BLOCK=65536;
const hash=(x:Uint8Array)=>createHash("sha256").update(x).digest("hex");
const scope={organization:"art-org",unit:"art-unit",establishment:"art-shop",installation:"install-a",camera:"cam-a",scope:"a".repeat(64),repository:"repo"};
const scopes=[scope,{...scope,camera:"cam-b",installation:"install-b",scope:"b".repeat(64)}];
const target:RubiPlaybackTarget={principal:"private-test",visitRef:"1".repeat(64),viewVersion:"2".repeat(64),role:"ordinary"};
const bodies=[Buffer.alloc(BLOCK+17,0x19),Buffer.alloc(BLOCK+17,0x53)];
const clips=scopes.map((s,i)=>({role:i===0?"ordinary":"onii",expected:{object:{...s,visit:"visit-1",object:"object-"+i,generation:"gen-"+i,etag:"etag-"+i},
 sha256:hash(bodies[i]),byteSize:bodies[i].length,captureStartMs:now-10000,captureEndMs:now-5000,expiresMs:now+60000},
 blocks:[hash(bodies[i].subarray(0,BLOCK)),hash(bodies[i].subarray(BLOCK))]})) as unknown as PlaybackGrant["pair"];
const grant:PlaybackGrant={principal:target.principal,visitRef:target.visitRef,viewVersion:target.viewVersion,revision:"d".repeat(64),validUntilMs:now+10000,pair:clips};
function fixture(opts:{auth?:AuthorizePlayback;status?:number;editHeaders?:(h:string[])=>string[];payload?:(b:Buffer)=>Buffer;close?:()=>void;browser?:boolean}={}){
 let opened=0,closed=0,authCalls=0;
 const auth:AuthorizePlayback=async(t,s)=>{authCalls++;assert.equal(t.visitRef,target.visitRef);assert.equal(s.aborted,false);return opts.auth?opts.auth(t,s):grant;};
 const open:OpenRange=async(k,c,r,s)=>{
  opened++;assert.equal(s.aborted,false);
  const i=clips.findIndex(x=>visitObjectKey(x.expected.object)===k);assert.ok(i>=0);
  const e=clips[i].expected;assert.equal(c,'"'+e.object.etag+'"');
  const m=/^bytes=(\d+)-(\d+)$/.exec(r)!;
  const start=Number(m[1]),end=Number(m[2]);assert.ok(start%BLOCK===0&&end===Math.min(start+(opts.browser?32:1)*BLOCK,e.byteSize)-1 || (opts.browser===true&&start%BLOCK===0&&end<e.byteSize&&(end+1)%BLOCK===0));
  const b=bodies[i].subarray(start,end+1),data=opts.payload?opts.payload(b):b;
  const h=["Content-Type","video/mp4","ETag",c,"x-amz-meta-rubi-vinculo",visitObjectBinding(e.object),
   "x-amz-meta-rubi-versao",e.object.generation,"Content-Length",String(b.length),"Content-Range","bytes "+start+"-"+end+"/"+e.byteSize];
  return {status:opts.status??206,headers:opts.editHeaders?opts.editHeaders(h):h,
   body:(async function*(){yield data.subarray(0,5);if(data.length>5)yield data.subarray(5);})(),
   close:()=>{closed++;opts.close?.();}};
 };
 return {auth,open,counts:()=>({opened,closed,authCalls})};
}
const ctl=()=>new AbortController().signal;
function invoke(f:ReturnType<typeof fixture>,range:string|null,params:{target?:RubiPlaybackTarget;method?:string;tag?:string;enabled?:boolean;scope?:typeof scopes;clock?:()=>number;signal?:AbortSignal;browserWindow?:boolean}={}){
 const headers=new Headers();if(range!==null)headers.set("Range",range);if(params.tag)headers.set("If-Range",params.tag);
 return respondRubiVisitRange({enabled:params.enabled??true,target:params.target??target,scope:params.scope??scopes,method:params.method??"GET",headers,browserWindow:params.browserWindow},f.auth,f.open,params.signal??ctl(),params.clock??(()=>now));
}
test("exact authorized block, no overbroad range, both views use independent generations",async()=>{
 const f=fixture();
 const r=await invoke(f,"bytes=65533-");
 assert.equal(r.status,206);
 assert.equal(r.headers.get("Content-Range"),"bytes 65533-65535/65553");
 assert.equal(r.headers.get("Content-Length"),"3");
 assert.equal(r.headers.get("Location"),null);
 assert.deepEqual(Buffer.from(await r.arrayBuffer()),bodies[0].subarray(65533,65536));
 const b=await invoke(f,"bytes=-3",{target:{...target,role:"onii"}});
 assert.equal(b.status,206);assert.deepEqual(Buffer.from(await b.arrayBuffer()),bodies[1].subarray(-3));
 assert.equal(f.counts().opened,2);assert.equal(f.counts().closed,2);
});
test("HEAD, 416 and stale if-range disclose metadata only after live pair authorization",async()=>{
 const f=fixture(),h=await invoke(f,null,{method:"HEAD"});
 assert.equal(h.status,200);
 assert.equal(h.headers.get("Content-Length"),"65553");
 const size=Buffer.alloc(8);size.writeBigUInt64BE(BigInt(bodies[0].length));
 const tag='"'+createHash("sha256").update("rubi-painel-intervalo-v1\0").update(Buffer.from(target.visitRef,"hex"))
  .update(Buffer.from(target.viewVersion,"hex")).update("ordinary").update(size).update(Buffer.from(clips[0].expected.sha256,"hex")).digest("hex")+'"';
 assert.equal(tag,'"65f996fbdd9a4309ef68975821b3b9b926b1b26adc7b735c09e489e64a39584e"');
 assert.equal(h.headers.get("ETag"),tag);
 assert.equal((await invoke(f,"bytes=999999-")).status,416);
 assert.equal((await invoke(f,"bytes=0-4",{tag:'"'+"0".repeat(64)+'"'})).status,412);
 assert.equal(f.counts().opened,0);
 assert.equal((await invoke(f,"bytes=0-4",{tag})).status,206);
 const denied=fixture({auth:async()=>null});
 for(const [range,method] of [[null,"HEAD"],["bytes=999999-","GET"]] as const){
  const r=await invoke(denied,range,{method});assert.equal(r.status,404);assert.equal(r.headers.get("ETag"),null);assert.equal(r.headers.get("Content-Range"),null);
 }
});
test("default disabled, ambiguous headers, no range, scope or mismatched paired window deny before upstream",async()=>{
 const f=fixture();
 for(const bad of [null,"bytes=0-1,2-3","bytes=0-1, bytes=0-1","bytes=1e4-","bytes=-","bytes= 1-2"]){
  assert.equal((await invoke(f,bad)).status,404);
 }
 assert.equal((await invoke(f,"bytes=0-1",{enabled:false})).status,404);
 assert.equal((await invoke(f,"bytes=0-1",{scope:[scopes[1],scopes[0]]})).status,404);
 const g=structuredClone(grant);(g.pair[1].expected as {captureEndMs:number}).captureEndMs--;
 const wrong=fixture({auth:async()=>g});
 assert.equal((await invoke(wrong,"bytes=0-1")).status,404);
 assert.equal(f.counts().opened,0);assert.equal(wrong.counts().opened,0);
});
test("provider 200 instead of 206, stale identity, Content-Range and bytes mismatch never expose data",async()=>{
 const opts=[{status:200},{status:412},{editHeaders:(h:string[])=>h.map(x=>x==="gen-0"?"gen-other":x)},
 {editHeaders:(h:string[])=>[...h,"Content-Range","bytes 0-65535/65553"]},
 {editHeaders:(h:string[])=>h.map(x=>x==="bytes 0-65535/65553"?"bytes 0-65535/65554":x)},
 {payload:(b:Buffer)=>Buffer.alloc(b.length)}, {payload:(b:Buffer)=>b.subarray(0,-1)},
 {payload:(b:Buffer)=>Buffer.concat([b,Buffer.from([0])])}];
 for(const opt of opts){const f=fixture(opt),r=await invoke(f,"bytes=0-4");
  assert.equal(r.status,404);assert.equal(r.headers.get("ETag"),null);assert.equal((await r.arrayBuffer()).byteLength,0);
  assert.equal(f.counts().closed,1);}
});
test("revocation/revision change in complementary angle during and after transfer fails closed",async()=>{
 for(const phase of [3,4,6]){
  let call=0;const f=fixture({auth:async()=>{if(++call<phase)return grant;
   const g=structuredClone(grant);(g.pair[1].expected.object as {generation:string}).generation="changed";return g;}});
  const r=await invoke(f,"bytes=0-2");assert.equal(r.status,404);assert.equal((await r.arrayBuffer()).byteLength,0);assert.equal(f.counts().closed,1);
 }
 let revoked=false;
 const f=fixture({auth:async()=>revoked?null:grant,close:()=>{revoked=true;}});
 assert.equal((await invoke(f,"bytes=0-2")).status,404);
});
test("deadline from capture, abort and regressed clock do not release any bytes",async()=>{
 const g=structuredClone(grant);for(const c of g.pair){(c.expected as {captureStartMs:number;captureEndMs:number}).captureStartMs=now-168*3600000;(c.expected as {captureEndMs:number}).captureEndMs=now-168*3600000+1;}
 const old=fixture({auth:async()=>g});assert.equal((await invoke(old,"bytes=0-2")).status,404);assert.equal(old.counts().opened,0);
 const ctl=new AbortController(),f=fixture({auth:async()=>{ctl.abort();return grant;}});
 assert.equal((await invoke(f,"bytes=0-2",{signal:ctl.signal})).status,404);assert.equal(f.counts().opened,0);
 let n=0;const back=fixture();assert.equal((await invoke(back,"bytes=0-2",{clock:()=>++n<5?now:now-1})).status,404);
});
test("SDK Range signature must bind both conditional headers and exact fixed target",()=>{
 const key=visitObjectKey(clips[0].expected.object),origin="https://"+"c".repeat(32)+".r2.cloudflarestorage.com",bucket="private-test";
 const u=new URL(origin+"/"+bucket+"/"+key);
 for(const [k,v] of Object.entries({"X-Amz-Algorithm":"AWS4-HMAC-SHA256","X-Amz-Credential":"FAKE/20261230/auto/s3/aws4_request","X-Amz-Date":"20261230T080000Z","X-Amz-Expires":"10","X-Amz-SignedHeaders":"host;if-match;range","X-Amz-Signature":"a".repeat(64)}))u.searchParams.set(k,v);
 assert.equal(validatedRubiGet(u.href,origin,bucket,key,true).href,u.href);
 assert.throws(()=>validatedRubiGet(u.href,origin,bucket,key));
 u.searchParams.set("X-Amz-SignedHeaders","host;if-match");
 assert.throws(()=>validatedRubiGet(u.href,origin,bucket,key,true));
});
test("request abort bounds a nonresponding authority, with no access to storage",async()=>{
 const c=new AbortController(),f=fixture({auth:async()=>new Promise(()=>{})});
 const p=invoke(f,"bytes=0-2",{signal:c.signal});
 setTimeout(()=>c.abort(),15);
 const r=await p;assert.equal(r.status,404);assert.equal(f.counts().opened,0);
});

test("period browser requests use bounded multi-block Range and full short GET",async()=>{
 const f=fixture({browser:true});
 const r=await invoke(f,"bytes=0-",{browserWindow:true});
 assert.equal(r.status,206);assert.equal(r.headers.get("Content-Range"),"bytes 0-65552/65553");
 assert.deepEqual(Buffer.from(await r.arrayBuffer()),bodies[0]);assert.equal(f.counts().authCalls,2);
 const full=await invoke(f,null,{browserWindow:true});
 assert.equal(full.status,200);assert.equal(full.headers.get("Content-Range"),null);
 assert.deepEqual(Buffer.from(await full.arrayBuffer()),bodies[0]);
});
test("period browser multi-block response fails closed on later block corruption or final revocation",async()=>{
 const bad=fixture({browser:true,payload:b=>{const copy=Buffer.from(b);copy[BLOCK]^=1;return copy;}});
 const r=await invoke(bad,"bytes=0-",{browserWindow:true});
 assert.equal(r.status,404);assert.equal((await r.arrayBuffer()).byteLength,0);
 let revoked=false;
 const f=fixture({browser:true,auth:async()=>revoked?null:grant,close:()=>{revoked=true;}});
 assert.equal((await invoke(f,"bytes=0-",{browserWindow:true})).status,404);
});
