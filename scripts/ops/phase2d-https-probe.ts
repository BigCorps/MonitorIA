import {createHash,createPrivateKey,randomUUID,sign} from "node:crypto";
import {execFile} from "node:child_process";
import {mkdtemp,readFile,writeFile,rm,realpath,lstat} from "node:fs/promises";
import {homedir,tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {gunzipSync} from "node:zlib";
import assert from "node:assert/strict";
import {extractSaleDisplayFrames} from "../../src/pdv-legal/recovered-video-frames";
import {inspectPdvUploadedVideo} from "../../src/pdv-legal/uploaded-video-integrity";
import {PHASE2D_SYNTHETIC_FIXTURE as fixture,PHASE2D_SYNTHETIC_PATH,phase2dSyntheticSigningMessage} from "../../src/pdv-legal/phase2d-synthetic-contract";

const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const run=promisify(execFile);
async function main(){
 if(process.argv.length!==3||process.argv[2]!=="--synthetic-only"||process.platform!=="linux"||process.arch!=="x64"||process.getuid?.()===0)throw Error("synthetic_nonroot_linux_x64_only");
 const keyPath=join(homedir(),".local/state/monitoria-2d-synthetic/key.pem"),meta=await lstat(keyPath);
 if(!meta.isFile()||meta.uid!==process.getuid?.()||(meta.mode&0o077)!==0||meta.size>4096||await realpath(keyPath)!==keyPath)throw Error("private_key_permissions");
 const key=createPrivateKey(await readFile(keyPath));
 if(key.asymmetricKeyType!=="ed25519")throw Error("private_key_type");
 async function call(body:unknown){
  const requestId=randomUUID(),timestamp=String(Date.now()),bytes=Buffer.from(JSON.stringify(body)),digest=sha(bytes),signature=sign(null,Buffer.from(phase2dSyntheticSigningMessage(timestamp,requestId,digest)),key).toString("base64");
  const response=await fetch("https://monitoria.cam"+PHASE2D_SYNTHETIC_PATH,{method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000),headers:{"content-type":"application/json","x-monitoria-2d-time":timestamp,"x-monitoria-2d-id":requestId,"x-monitoria-2d-body-sha256":digest,"x-monitoria-2d-signature":signature},body:bytes});
  if(!response.ok){await response.body?.cancel();throw Error("synthetic_http_"+response.status);}
  const reader=response.body?.getReader();if(!reader)throw Error("response_body");let size=0;const chunks:Uint8Array[]=[];
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw Error("response_limit");}chunks.push(value);}}finally{reader.releaseLock();}
  const json=JSON.parse(Buffer.concat(chunks,size).toString("utf8"));
  if(json.requestId!==requestId)throw Error("response_request_id");
  return json;
 }
 const job=await call({action:"fixture"});
 assert.equal(job.code,"fixture");assert.deepEqual(job.fixture,fixture);
 const root=await realpath(await mkdtemp(join(tmpdir(),"monitoria-2d-https-")));
 try{
  const archive=await readFile(resolve("runtime-assets/pdv/ffmpeg.gz"));
  if(archive.length>40*1024*1024||sha(archive)!=="bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa")throw Error("decoder_archive");
  const binary=gunzipSync(archive,{maxOutputLength:85*1024*1024});if(sha(binary)!=="e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99")throw Error("decoder_hash");
  const exe=join(root,"ffmpeg"),input=join(root,"synthetic.mp4");await writeFile(exe,binary,{mode:0o500});
  await run(exe,["-nostdin","-hide_banner","-loglevel","error","-f","lavfi","-i","testsrc2=size=1280x720:rate=15","-t","15","-an","-c:v","libx264","-preset","ultrafast","-threads","1","-b:v","650k","-maxrate","850k","-bufsize","1300k","-movflags","+faststart","-f","mp4",input],{timeout:60000,killSignal:"SIGKILL",maxBuffer:1024*1024,env:{PATH:"/usr/bin:/bin",LANG:"C",NODE_ENV:"production"},cwd:root});
  const original=await readFile(input),source=inspectPdvUploadedVideo(original,fixture.seconds);
  if(!source||source.byteSize!==fixture.byteSize||source.contentSha256!==fixture.videoSha256)throw Error("synthetic_source_mismatch");
  const frames=await extractSaleDisplayFrames(original,source.actualDurationSeconds);
  const gallery={version:1,videoSha256:source.contentSha256,frames:frames.map((f,i)=>({role:fixture.gallery.frames[i]!.role,offsetMs:f.offsetMs,byteSize:f.bytes.length,sha256:sha(f.bytes)}))};
  assert.deepEqual(gallery,fixture.gallery);
  const result=await call({action:"verify",gallery,frames:frames.map(f=>f.bytes.toString("base64"))});
  assert.equal(result.code,"SYNTHETIC_HTTPS_PASSED");assert.equal(result.frames,3);assert.equal(result.productionWrites,0);assert.equal(result.storageRequests,0);
  console.log(JSON.stringify({status:result.code,frames:3,sourceSha256:source.contentSha256,networkRequests:2,productionWrites:0,storageRequests:0}));
 }finally{await rm(root,{recursive:true,force:true});}
}
main().catch(error=>{const code=error instanceof Error&&/^synthetic_http_\d{3}$/.test(error.message)?error.message:"synthetic_probe_failed";console.error(code);process.exitCode=1;});
