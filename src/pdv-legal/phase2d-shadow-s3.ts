import {S3Client,GetObjectCommand} from "@aws-sdk/client-s3";
import {getSignedUrl} from "@aws-sdk/s3-request-presigner";

// Only for the disconnected 2D candidate, never import into the synthetic or
// canonical route. The key is derived by the authenticated transport.
const KEY=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.mp4$/;
const ETAG=/^"[a-fA-F0-9]{32}(-[0-9]+)?"$/;
export async function signPhase2dShadowGet(credentials:{accessKeyId:string;secretAccessKey:string},key:string,signingAt:Date,ttl:number,ifMatch:string){
 if(!credentials.accessKeyId||!credentials.secretAccessKey||!KEY.test(key)||!ETAG.test(ifMatch)||!Number.isInteger(ttl)||ttl<1||ttl>60||!Number.isFinite(signingAt.getTime()))throw Error("shadow_signing_invalid");
 const client=new S3Client({region:"us-west-2",endpoint:"https://xwejfayeackbrilipgrj.storage.supabase.co/storage/v1/s3",forcePathStyle:true,credentials,
  requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
 try{
  const signed=await getSignedUrl(client,new GetObjectCommand({Bucket:"pdv-sale-clips",Key:key,IfMatch:ifMatch}),{expiresIn:ttl,signingDate:signingAt,signableHeaders:new Set(["if-match"])});
  const u=new URL(signed);
  if(u.searchParams.get("X-Amz-SignedHeaders")!=="host;if-match")throw Error("shadow_condition_unsigned");
  return signed;
 }finally{client.destroy();}
}
