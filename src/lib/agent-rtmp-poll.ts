// No state shared between polls. Any uncertain read uses the full path.
export async function rtmpQueueEmpty(probe:()=>PromiseLike<{error:unknown;data:unknown}>){
 try{
  const result=await probe();
  return result.error===null&&Array.isArray(result.data)&&result.data.length===0;
 }catch{return false;}
}
