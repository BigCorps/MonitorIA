/** Bounded reads of signed per-period metadata. One bad or slow association
 * must not hide successful associations for every other card. The caller
 * authenticates before invoking and checks current access again before return. */
export async function collectPeriodCardMedia<Row extends {id:string},Media>(
 rows:readonly Row[],signal:AbortSignal,read:(row:Row)=>Promise<Media|null>,reauthorize:()=>Promise<boolean>
):Promise<Map<string,Media>>{
 const result=new Map<string,Media>();
 if(!rows.length||rows.length>20||signal.aborted)return result;
 for(let i=0;i<rows.length&&!signal.aborted;i+=4){
  await Promise.all(rows.slice(i,i+4).map(async row=>{
   try{
    if(signal.aborted)return;
    const value=await read(row);
    if(value!==null&&!signal.aborted)result.set(row.id,value);
   }catch{/* Other independent authorized cards remain eligible. */}
  }));
 }
 if(!result.size)return result;
 try{if(await reauthorize())return result;}catch{/* Fail closed on lost access. */}
 return new Map<string,Media>();
}
