import {S3Client,GetObjectCommand} from "@aws-sdk/client-s3";
import {getSignedUrl} from "@aws-sdk/s3-request-presigner";
import {conditionalSyntheticKey,CONDITIONAL_BUCKET,CONDITIONAL_STORAGE_ORIGIN,CONDITIONAL_BASE} from "./phase2d-s3-conditional-contract";

const KEY=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.mp4$/;
const ETAG=/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/;
type Credentials={accessKeyId:string;secretAccessKey:string};
// Shared private implementation: only the two fixed wrappers below can call
// it. The synthetic wrapper cannot select a production clip or another bucket.
async function signFixedGet(credentials:Credentials,bucket:"pdv-sale-clips"|typeof CONDITIONAL_BUCKET,key:string,signingAt:Date,ttl:number,ifMatch:string|null){
 if(!credentials.accessKeyId||!credentials.secretAccessKey||(ifMatch!==null&&!ETAG.test(ifMatch))||!Number.isInteger(ttl)||ttl<1||ttl>60||!Number.isFinite(signingAt.getTime()))throw Error("shadow_signing_invalid");
 const client=new S3Client({region:"us-west-2",endpoint:CONDITIONAL_STORAGE_ORIGIN+CONDITIONAL_BASE,forcePathStyle:true,credentials,
  requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
 try{
  const signed=await getSignedUrl(client,new GetObjectCommand({Bucket:bucket,Key:key,...(ifMatch===null?{}:{IfMatch:ifMatch})}),{expiresIn:ttl,signingDate:signingAt,...(ifMatch===null?{}:{signableHeaders:new Set(["if-match"])})});
  const u=new URL(signed),p=u.searchParams;
  if(u.href!==signed||u.origin!==CONDITIONAL_STORAGE_ORIGIN||u.pathname!==CONDITIONAL_BASE+"/"+bucket+"/"+key||u.username||u.password||u.hash||
   p.get("X-Amz-SignedHeaders")!==(ifMatch===null?"host":"host;if-match")||p.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||
   p.get("X-Amz-Expires")!==String(ttl)||!/^[a-f0-9]{64}$/.test(p.get("X-Amz-Signature")??"")||p.has("X-Amz-Security-Token"))throw Error("shadow_condition_unsigned");
  return signed;
 }finally{client.destroy();}
}
// Real candidate remains disconnected: exact private clip key + mandatory ETag.
export async function signPhase2dShadowGet(credentials:Credentials,key:string,signingAt:Date,ttl:number,ifMatch:string){
 if(!KEY.test(key)||!ETAG.test(ifMatch))throw Error("shadow_signing_invalid");
 return signFixedGet(credentials,"pdv-sale-clips",key,signingAt,ttl,ifMatch);
}
// Only fixed synthetic fixture, exact fresh probe run.
export async function signConditionalSyntheticGet(credentials:Credentials,run:string,signingAt:Date,ttl:number,ifMatch:string|null){
 return signFixedGet(credentials,CONDITIONAL_BUCKET,conditionalSyntheticKey(run),signingAt,ttl,ifMatch);
}
