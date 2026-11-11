/** Resolve the private sequence with a fixed number of concurrent operations.
 * Keeps the server's immutable evidence order while cancelling sibling work on
 * any failed digest, zone masking or deadline. No background operations. */
export async function mapTemporalFramesBounded<T,R>(
 items:readonly T[],
 parallelism:number,
 outerSignal:AbortSignal,
 work:(item:T,index:number,signal:AbortSignal)=>Promise<R>,
):Promise<R[]>{
 if(!Number.isInteger(parallelism)||parallelism<1||parallelism>8||
    items.length<2||items.length>64||outerSignal.aborted)
  throw new Error("pdv_temporal_parallel_invalid");
 const stop=new AbortController();
 const signal=AbortSignal.any([outerSignal,stop.signal]);
 const results=new Array<R>(items.length);
 let next=0,failed=false,firstFailure:unknown=null;
 await Promise.all(Array.from({length:Math.min(parallelism,items.length)},async()=>{
  while(!signal.aborted){
   const i=next++;
   if(i>=items.length)break;
   try{results[i]=await work(items[i]!,i,signal);}
   catch(error){
    if(!failed){failed=true;firstFailure=error;stop.abort();}
    break;
   }
  }
 }));
 if(failed)throw firstFailure instanceof Error?firstFailure:new Error("pdv_temporal_parallel_failed");
 if(signal.aborted||results.length!==items.length)throw new Error("pdv_temporal_parallel_aborted");
 return results;
}
