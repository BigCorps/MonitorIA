// The immutable source is an already authorized fragmented MP4. Only its
// first complete fragment is decoded; never fall back to downloading a clip.
export const PERIOD_PREVIEW_BYTES=512*1024;
export function firstPreviewFragment(data:Uint8Array):Uint8Array|null{
 if(!data.length||data.length>PERIOD_PREVIEW_BYTES)return null;
 const v=new DataView(data.buffer,data.byteOffset,data.byteLength);
 let at=0,ftyp=false,moov=false,moof=false;
 while(at+8<=data.length){
  let size=v.getUint32(at),head=8;
  const type=String.fromCharCode(...data.subarray(at+4,at+8));
  if(size===1){
   if(at+16>data.length)return null;
   const n=v.getBigUint64(at+8);if(n>BigInt(PERIOD_PREVIEW_BYTES))return null;
   size=Number(n);head=16;
  }
  if(size<head||size>data.length-at)return null;
  if(type==="ftyp"){if(at!==0||ftyp)return null;ftyp=true;}
  if(type==="moov"){if(!ftyp||moov||moof)return null;moov=true;}
  if(type==="moof"){if(!moov||moof)return null;moof=true;}
  if(type==="mdat"){return moof?data.slice(0,at+size):null;}
  at+=size;
 }
 return null;
}
export function validPreviewRange(status:number,contentType:string|null,contentRange:string|null,contentLength:string|null){
 if(status!==206||contentType!=="video/mp4"||!contentLength||!/^\d+$/.test(contentLength))return null;
 const r=/^bytes 0-(\d+)\/(\d+)$/.exec(contentRange??"");
 if(!r)return null;
 const end=Number(r[1]),total=Number(r[2]),length=Number(contentLength);
 return [end,total,length].every(Number.isSafeInteger)&&end>=0&&total>end&&length===end+1&&length<=PERIOD_PREVIEW_BYTES?length:null;
}
