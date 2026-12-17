import { MAX_CSV_BYTES } from "./csv-sales-diagnostic";

const MAX_BODY = MAX_CSV_BYTES + 16_000;
type Result = {ok:true;form:FormData}|{ok:false;status:400|413;message:string};
const tooLarge = ():Result => ({ok:false,status:413,message:"O arquivo excede o limite de 750 KB."});
const invalid = ():Result => ({ok:false,status:400,message:"Envie um arquivo CSV ou Excel válido."});

/** Enforce the byte limit on the stream, not only on client-provided headers. */
export async function readDiagnosticMultipart(request:Request):Promise<Result> {
  const contentType=request.headers.get("content-type")??"";
  if(!/^multipart\/form-data\s*;/i.test(contentType)||!request.body)return invalid();
  const declared=request.headers.get("content-length");
  if(declared!==null) {
    const size=Number(declared);
    if(!Number.isSafeInteger(size)||size<=0)return invalid();
    if(size>MAX_BODY)return tooLarge();
  }
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];
  let total=0;
  try {
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>MAX_BODY){await reader.cancel().catch(()=>{});return tooLarge();}
      chunks.push(value);
    }
    if(!total)return invalid();
    const body=new Uint8Array(total);
    let offset=0;
    for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.byteLength;}
    const form=await new Response(body,{headers:{"Content-Type":contentType}}).formData();
    return {ok:true,form};
  }catch{return invalid();}
  finally{reader.releaseLock();}
}
