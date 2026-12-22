import {createHash} from "node:crypto";
import { after } from "next/server";
import { createAdminClient } from "./supabase/admin";

// Numeric route IDs are fixed by docs/operations/origin-meter-5a.sql.
const stop=Date.parse("2026-12-23T20:00:00Z");
const active=process.env.VERCEL_ENV==="production";
const empty=new WeakSet<Request>();
export function markIdle(req:Request){if(active&&Date.now()<stop)empty.add(req);}
export function inputSize(req:Request){
 if(!req.body)return 0;
 const v=req.headers.get("content-length");
 return v!==null&&/^\d{1,8}$/.test(v)?Number(v):-1;
}
function bytes(headers:Headers){
 let total=2;
 headers.forEach((value,key)=>{total+=Buffer.byteLength(key)+Buffer.byteLength(value)+4;});
 return total;
}
const station=new WeakMap<Request,string>();
const result=new WeakMap<Request,number>();
export function identifyStation(req:Request,id:string){
 if(active&&Date.now()<stop&&typeof id==="string"&&/^[0-9a-f-]{36}$/i.test(id))
  station.set(req,createHash("sha256").update("meter-20261222:"+id.toLowerCase()).digest("hex").slice(0,20));
}
export function markOutcome(req:Request,code:number){
 if(active&&Date.now()<stop)result.set(req,code);
}
export function outcome<T extends Response>(req:Request,code:number,response:T):T{
 markOutcome(req,code);
 return response;
}
type Row={t:string|null;v:number;b:number;r:number;s:number;k:number;n:number;i:number;h:number;o:number;a:number;y:number;d:number;e:number};
let started=Date.now(),count=0;
const groups=new Map<string,Row>();
async function send(rows:Row[]){
 try{
  await createAdminClient().rpc("flush_origin_meter_5a",{rows_in:rows}).abortSignal(AbortSignal.timeout(2000));
 }catch{/* fail open, no retries */}
}
function record(route:number,req:Request,res:Response|undefined,start:number){
 const now=Date.now(),b=Math.floor(now/300000),s=res?.status??500;
 const i=inputSize(req),h=bytes(req.headers),o=res?bytes(res.headers):0;
 const k=i<=0?i:1+Math.ceil(Math.log2(i));
 const t=station.get(req)??null,v=result.get(req)??(s>=400?1:0);
 const key=[b,route,s,k,t,v].join("/");
 const row=groups.get(key)??{t,v,b,r:route,s,k,n:0,i:0,h:0,o:0,a:0,y:0,d:0,e:0};
 groups.set(key,row);
 row.n++; row.i+=Math.max(0,i); row.h+=h; row.o+=o;
 row.d+=Math.max(0,now-start); if(empty.has(req))row.e++;
 // Only small JSON endpoints. Sample response lengths without parsing or storing content.
 if(res&&Math.random()<1/32){
  if(!res.body)row.a++;
  else if(res.headers.get("content-type")?.startsWith("application/json")){
   try{
    const copy=res.clone();
    after(async()=>{
     try{
      const reader=copy.body!.getReader();let total=0;
      for(;;){
       const part=await reader.read();
       if(part.done)break;
       total+=part.value.byteLength;
       if(total>262144){void reader.cancel().catch(()=>{});return;}
      }
      row.a++;row.y+=total;
     }catch{/* missing sample */}
    });
   }catch{/* missing sample */}
  }
 }
 if(++count>=128||now-started>=120000||i>=1048576&&count>=16){
  const rows=Array.from(groups.values());
  groups.clear();started=now;count=0;
  after(()=>send(rows));
 }
}
export async function measured<T extends Response>(route:number,req:Request,run:()=>Promise<T>):Promise<T>{
 if(!active||Date.now()>=stop)return run();
 const start=Date.now();let res:T|undefined;
 try{res=await run();return res;}
 finally{try{record(route,req,res,start);}catch{/* never affect request handling */}}
}
