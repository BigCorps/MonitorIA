import {createHash} from "node:crypto";
import {parseSaleGallery,type SaleGallery} from "./sale-display-gallery-production-policy";
export const GALLERY_ORIGIN="https://monitoria.cam";
export const GALLERY_PATH="/api/internal/pdv/phase2d-gallery";
export const GALLERY_BODY_MAX=350000;
export const GALLERY_UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const GALLERY_HASH=/^[a-f0-9]{64}$/;
export const galleryHash=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
export const gallerySigningMessage=(time:string,nonce:string,digest:string)=>JSON.stringify(["monitoria-2d-gallery-production-v1","POST",GALLERY_ORIGIN,GALLERY_PATH,time,nonce,digest]);
export function galleryFields(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
 return !!value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
}
export async function boundedGalleryBody(body:ReadableStream<Uint8Array>|null,length:string|null,limit:number,deadlineMs=5000):Promise<Buffer>{
 if(!body||length!==null&&(!/^\d{1,9}$/.test(length)||Number(length)>limit))throw Error("body_limit");
 const reader=body.getReader(),parts:Uint8Array[]=[];let size=0,timer:ReturnType<typeof setTimeout>|undefined;
 const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("body_timeout")),deadlineMs);});
 try{
  for(;;){const {done,value}=await Promise.race([reader.read(),timeout]);if(done)break;
   size+=value.length;if(size>limit)throw Error("body_limit");parts.push(value);}
  if(length!==null&&Number(length)!==size)throw Error("body_limit");
  return Buffer.concat(parts,size);
 }catch(e){void reader.cancel().catch(()=>{});throw e;}finally{clearTimeout(timer);reader.releaseLock();}
}
export function validateGalleryResult(raw:unknown,sourceSha:string,actualSeconds:number,images:unknown):{gallery:SaleGallery;bytes:Buffer[]}|null{
 const gallery=parseSaleGallery(raw,sourceSha);
 if(!gallery||gallery.version!==1||!Number.isFinite(actualSeconds)||actualSeconds<1||actualSeconds>200||
  gallery.frames[0]!.offsetMs>1000||
  Math.abs(gallery.frames[1]!.offsetMs-actualSeconds*500)>Math.max(500,actualSeconds*50)||
  gallery.frames[2]!.offsetMs<actualSeconds*750||gallery.frames[2]!.offsetMs>actualSeconds*1000+200||
  !Array.isArray(images)||images.length!==3)return null;
 const bytes:Buffer[]=[];
 for(const [index,rawImage] of images.entries()){
  const frame=gallery.frames[index]!;
  if(typeof rawImage!=="string"||rawImage.length!==4*Math.ceil(frame.byteSize/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(rawImage))return null;
  const b=Buffer.from(rawImage,"base64");
  if(b.toString("base64")!==rawImage||b.length!==frame.byteSize||galleryHash(b)!==frame.sha256||b[0]!==255||b[1]!==216||b[b.length-2]!==255||b[b.length-1]!==217)return null;
  bytes.push(b);
 }
 return {gallery,bytes};
}
