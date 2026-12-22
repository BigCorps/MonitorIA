/** Only called after a successful claim. No change to camera-level grants. */
export async function clipSamplingHint(
 capability:string|null, cloud:boolean, windows:boolean, attempts:number,
 check:()=>Promise<boolean>,remainingMs:number
){
 if(capability!=="1"||cloud===windows)return {};
 if(cloud)return {sampleFromMp4:"worker" as const};
 if(attempts!==0||remainingMs<500)return {};
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const ok=await Promise.race([check(),new Promise<false>(resolve=>{
   timer=setTimeout(()=>resolve(false),450);
  })]);
  return ok?{sampleFromMp4:"server" as const}:{};
 }catch{return {};}
 finally{if(timer!==undefined)clearTimeout(timer);}
}
