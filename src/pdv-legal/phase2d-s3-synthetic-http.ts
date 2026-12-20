import {createHash,createHmac,timingSafeEqual} from "node:crypto";
import {S3Client,GetObjectCommand} from "@aws-sdk/client-s3";
import {getSignedUrl} from "@aws-sdk/s3-request-presigner";
import {z} from "zod";
import {authenticatePhase2d,validWindow,reply,type Phase2dEnv} from "./phase2d-synthetic-http";
import {PHASE2D_S3_PATH,PHASE2D_S3_ORIGIN,PHASE2D_S3_BASE,PHASE2D_S3_BUCKET,PHASE2D_S3_RUN,phase2dS3Key,PHASE2D_S3_TTL,PHASE2D_S3_SHA,PHASE2D_S3_SIZE,PHASE2D_S3_BASE64,phase2dS3SigningMessage} from "./phase2d-s3-synthetic-contract";

const actions=z.discriminatedUnion("action",[
 z.object({action:z.literal("prepare")}).strict(),
 z.object({action:z.literal("cleanup"),run:z.string().regex(PHASE2D_S3_RUN),notBefore:z.number().int().safe().positive(),receipt:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
]);
function cleanupReceipt(secret:string,run:string,notBefore:number){
 const key=createHmac("sha256",secret).update("monitoria-2d-s3-cleanup-key-v1").digest();
 return createHmac("sha256",key).update(JSON.stringify(["monitoria-2d-s3-cleanup-v1",run,notBefore,PHASE2D_S3_SHA])).digest("hex");
}
type Credentials={accessKeyId:string;secretAccessKey:string};
export async function signFixedSyntheticGet(credentials:Credentials,now:Date,run:string){
 const key=phase2dS3Key(run);
 const client=new S3Client({region:"us-west-2",endpoint:PHASE2D_S3_ORIGIN+PHASE2D_S3_BASE,forcePathStyle:true,credentials,
  requestChecksumCalculation:"WHEN_REQUIRED",responseChecksumValidation:"WHEN_REQUIRED"});
 try{
  const signed=await getSignedUrl(client,new GetObjectCommand({Bucket:PHASE2D_S3_BUCKET,Key:key}),{expiresIn:PHASE2D_S3_TTL,signingDate:now});
  const u=new URL(signed);
  if(u.origin!==PHASE2D_S3_ORIGIN||u.pathname!==PHASE2D_S3_BASE+"/"+PHASE2D_S3_BUCKET+"/"+key||u.username||u.password||u.hash||
    u.searchParams.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||u.searchParams.get("X-Amz-Expires")!==String(PHASE2D_S3_TTL)||
    !/^[a-f0-9]{64}$/.test(u.searchParams.get("X-Amz-Signature")??"")||u.searchParams.has("X-Amz-Security-Token"))throw new Error("invalid_signature_destination");
  return signed;
 }finally{client.destroy();}
}
export type SyntheticStorage={create:(run:string,bytes:Buffer)=>Promise<boolean>;remove:(run:string)=>Promise<boolean>};
/** Separate, time-bounded synthetic surface. No arbitrary key, path, bucket,
 * URL, expiry, data or real identifiers. Create must reject existing objects. */
export async function handlePhase2dS3(request:Request,env:Phase2dEnv,storage:()=>SyntheticStorage,clock:()=>number=Date.now,signer=signFixedSyntheticGet):Promise<Response>{
 if(env.VERCEL_ENV!=="production"||new URL(request.url).origin!=="https://monitoria.cam")return reply("disabled",404);
 const accessKeyId=env.MONITORIA_2D_S3_ACCESS_KEY_ID,secretAccessKey=env.MONITORIA_2D_S3_SECRET_ACCESS_KEY;
 if(!accessKeyId||!secretAccessKey)return reply("disabled",404);
 const auth=await authenticatePhase2d(request,env,clock,PHASE2D_S3_PATH,phase2dS3SigningMessage);
 if(auth instanceof Response)return auth;
 const parsed=actions.safeParse(auth.body);
 if(!parsed.success)return reply("invalid_action",400);
 if(parsed.data.action==="cleanup"){
  const {run,notBefore,receipt}=parsed.data;
  if(clock()<notBefore||!timingSafeEqual(Buffer.from(receipt,"hex"),Buffer.from(cleanupReceipt(secretAccessKey,run,notBefore),"hex")))return reply("cleanup_not_authorized",403);
  return await storage().remove(run)?reply("SYNTHETIC_CLEANUP_OK",200,{requestId:auth.requestId}):reply("cleanup_failed",503);
 }
 const canIssue=(now:number)=>validWindow(env,now)&&Math.abs(Number(auth.timestamp)-now)<=60000&&Date.parse(env.MONITORIA_2D_SYNTHETIC_UNTIL??"")-now>130000;
 if(!canIssue(clock()))return reply("window_closed",403);
 const bytes=Buffer.from(PHASE2D_S3_BASE64,"base64");
 if(bytes.length!==PHASE2D_S3_SIZE||createHash("sha256").update(bytes).digest("hex")!==PHASE2D_S3_SHA)return reply("fixture_invalid",503);
 const run=auth.requestId+"-"+auth.timestamp;
 const backend=storage();
 if(!await backend.create(run,bytes))return reply("fixture_not_created",409);
 try{
  const now=clock();
  if(!canIssue(now))throw new Error("window_closed");
  const url=await signer({accessKeyId,secretAccessKey},new Date(now),run);
  if(!canIssue(clock()))throw new Error("window_closed");
  const notBefore=Math.max(now+PHASE2D_S3_TTL*1000,Number(auth.timestamp)+60000)+5000;
  return reply("SYNTHETIC_S3_READY",200,{requestId:auth.requestId,url,sha256:PHASE2D_S3_SHA,byteSize:PHASE2D_S3_SIZE,expiresIn:PHASE2D_S3_TTL,cleanup:{action:"cleanup",run,notBefore,receipt:cleanupReceipt(secretAccessKey,run,notBefore)}});
 }catch{
  // Once created, clean up this exact newly-created fixture only; no raw errors.
  try{await backend.remove(run);}catch{}
  return reply("signing_failed",503);
 }
}
