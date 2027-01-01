/** The caller authenticates each request and verifies the full private file
 * before handing it to this responder. All byte intervals are half-open. */
const CHUNK=64*1024,MAX_RANGE=32*CHUNK;
const secure={
 "Cache-Control":"private, no-store, max-age=0","Vary":"Authorization, Cookie",
 "Cross-Origin-Resource-Policy":"same-origin","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
};
const gone=()=>new Response(null,{status:404,headers:{...secure,"Content-Length":"0"}});

export function rescueRange(request:Request,total:number):{a:number;b:number;status:200|206}|null{
 if(!Number.isSafeInteger(total)||total<=0)return null;
 if(request.method==="HEAD")return {a:0,b:total,status:200};
 if(request.method!=="GET"||request.headers.has("if-range"))return null;
 const value=request.headers.get("range");
 if(value===null)return {a:0,b:total,status:200};
 const parts=/^bytes=([0-9]{0,12})-([0-9]{0,12})$/i.exec(value);
 if(!parts||(!parts[1]&&!parts[2]))return null;
 if(!parts[1]){
  const length=Math.min(total,MAX_RANGE,Number(parts[2]));
  return length>0?{a:total-length,b:total,status:206}:null;
 }
 const a=Number(parts[1]);
 const b=Math.min(total,a+MAX_RANGE,parts[2]?Number(parts[2])+1:total);
 return a<b?{a,b,status:206}:null;
}

export function rescueResponse(request:Request,total:number,range:ReturnType<typeof rescueRange>,
 bytes:Uint8Array|null,until:number):Response{
 const signal=request.signal,site=request.headers.get("sec-fetch-site");
 if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(until)||Date.now()>=until||signal.aborted||
    (request.method!=="GET"&&request.method!=="HEAD")||(site!==null&&site!=="same-origin"&&site!=="none"))return gone();
 const headers={...secure,"Accept-Ranges":"bytes"};
 const expected=rescueRange(request,total);
 if(!range||!expected)return new Response(null,{status:416,headers:{...headers,"Content-Range":"bytes */"+total,"Content-Length":"0"}});
 const {a,b,status}=range;
 if(a!==expected.a||b!==expected.b||status!==expected.status)return gone();
 const video={...headers,"Content-Type":"video/mp4","Content-Length":String(b-a)};
 if(request.method==="HEAD")return new Response(null,{status:200,headers:video});
 if(!(bytes instanceof Uint8Array)||bytes.byteLength!==total)return gone();

 let offset=a,timer:ReturnType<typeof setTimeout>|undefined;
 const cleanup=()=>{clearTimeout(timer);signal.removeEventListener("abort",stop);};
 let controller:ReadableStreamDefaultController<Uint8Array>;
 const stop=()=>{cleanup();controller.error(new Error("rubi_rescue_unavailable"));};
 const stream=new ReadableStream<Uint8Array>({
  start(control){
   controller=control;
   signal.addEventListener("abort",stop,{once:true});
   const deadline=()=>{
    const remaining=until-Date.now();
    if(remaining<=0||signal.aborted)return stop();
    timer=setTimeout(deadline,Math.min(remaining,2147483647));
    if(typeof timer==="object")timer.unref?.();
   };
   deadline();
  },
  pull(control){
   if(signal.aborted||Date.now()>=until)return stop();
   const next=Math.min(b,offset+CHUNK);
   control.enqueue(new Uint8Array(bytes.subarray(offset,next)));
   offset=next;
   if(offset===b){cleanup();control.close();}
  },
  cancel:cleanup,
 },{highWaterMark:0});
 return new Response(stream,{status,headers:{...video,...(status===206?{"Content-Range":"bytes "+a+"-"+(b-1)+"/"+total}:{})}});
}
