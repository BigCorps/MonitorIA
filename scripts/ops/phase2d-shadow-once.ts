import {createHash,createPrivateKey} from "node:crypto";
import {execFileSync} from "node:child_process";
import {lstatSync,readFileSync,writeFileSync,mkdtempSync,rmSync,statSync,realpathSync} from "node:fs";
import {homedir,tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {gunzipSync} from "node:zlib";
import sharp from "sharp";
import {runCanonicalPhase2dShadowWorker} from "../../src/pdv-legal/phase2d-shadow-canonical-worker";
import {inspectPdvUploadedVideo} from "../../src/pdv-legal/uploaded-video-integrity";
import {extractSaleDisplayFrames} from "../../src/pdv-legal/recovered-video-frames";

const archiveSha="bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa";
const decoderSha="e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99";
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
function runtime(){
 if(process.platform!=="linux"||process.arch!=="x64"||!process.version.startsWith("v22.")||process.getuid?.()===0||sharp.versions.sharp!=="0.35.5")throw Error("runtime");
 const root=realpathSync(tmpdir()),st=statSync(root);
 if(!process.env.TMPDIR||root!==resolve(process.env.TMPDIR)||!st.isDirectory()||st.uid!==process.getuid?.()||(st.mode&0o077))throw Error("tmpdir");
 sharp.cache(false);sharp.concurrency(1);
 const file=resolve("runtime-assets/pdv/ffmpeg.gz"),a=lstatSync(file);
 if(!a.isFile()||a.size>40*1024*1024)throw Error("decoder");
 const zip=readFileSync(file);if(sha(zip)!==archiveSha)throw Error("decoder");
 return {root,zip};
}
async function preflight(root:string,zip:Buffer){
 const d=mkdtempSync(join(root,"probe-"));
 try{
  const binary=gunzipSync(zip,{maxOutputLength:85*1024*1024});if(sha(binary)!==decoderSha)throw Error("decoder");
  const exe=join(d,"ffmpeg"),file=join(d,"synthetic.mp4");writeFileSync(exe,binary,{mode:0o700});binary.fill(0);
  // FFmpeg is not Node; intentionally supply only PATH/LANG (Next augments ProcessEnv with required NODE_ENV).
  execFileSync(exe,["-nostdin","-loglevel","error","-f","lavfi","-i","testsrc2=s=320x240:r=12:d=4","-an","-c:v","libx264","-threads","1",file],{timeout:12000,stdio:"pipe",env:{PATH:"/usr/bin:/bin",LANG:"C"} as unknown as NodeJS.ProcessEnv});
  const video=readFileSync(file),info=inspectPdvUploadedVideo(video,4);if(!info)throw Error("inspect");
  const frames=await extractSaleDisplayFrames(video,info.actualDurationSeconds);video.fill(0);
  if(frames.length!==3)throw Error("gallery");for(const frame of frames)frame.bytes.fill(0);
  console.log(JSON.stringify({status:"SHADOW_RUNTIME_READY",decoder:"verified",galleryFrames:3,customerReads:0,customerWrites:0}));
 }finally{rmSync(d,{force:true,recursive:true});}
}
async function main(){
 const args=process.argv.slice(2),{root,zip}=runtime();
 if(args.length===1&&args[0]==="--preflight"){await preflight(root,zip);return;}
 if(args.length!==3||args[0]!=="--one-sale-shadow"||args[1]!=="--job"||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(args[2]!))throw Error("explicit_job");
 zip.fill(0);
 const file=join(homedir(),".local/state/monitoria-2d-shadow/key.pem"),keyStat=lstatSync(file);
 if(!keyStat.isFile()||(keyStat.mode&0o077)||keyStat.uid!==process.getuid?.())throw Error("key_permissions");
 const key=createPrivateKey(readFileSync(file));if(key.asymmetricKeyType!=="ed25519")throw Error("key_type");
 const start=Date.now(),cpu=process.cpuUsage();const result=await runCanonicalPhase2dShadowWorker(args[2]!,key);
 const used=process.cpuUsage(cpu);
 console.log(JSON.stringify({...result,elapsedMs:Date.now()-start,cpuUserMs:Math.round(used.user/1000),cpuSystemMs:Math.round(used.system/1000),peakRssKiB:process.resourceUsage().maxRSS}));
 if(result.status!=="SHADOW_PASSED")process.exitCode=1;
}
main().catch(()=>{console.log(JSON.stringify({status:"SHADOW_STOPPED",stage:"runtime_prerequisite",customerWrites:0}));process.exitCode=1;});
