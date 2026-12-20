import {createHash,createPrivateKey} from "node:crypto";
import {lstatSync,readFileSync,statSync,realpathSync} from "node:fs";
import {homedir,tmpdir} from "node:os";
import {join,resolve} from "node:path";
import sharp from "sharp";
import {runProductionGalleryWorker} from "../../src/pdv-legal/phase2d-gallery-worker";
import {inspectPdvUploadedVideo} from "../../src/pdv-legal/uploaded-video-integrity";
import {extractSaleDisplayFrames} from "../../src/pdv-legal/recovered-video-frames";
async function main(){
 if(process.argv.length!==3||process.argv[2]!=="--production-once"||process.platform!=="linux"||process.arch!=="x64"||
  !process.version.startsWith("v22.")||process.getuid?.()===0||sharp.versions.sharp!=="0.35.5")throw Error("runtime");
 const root=realpathSync(tmpdir()),st=statSync(root);
 if(!process.env.TMPDIR||root!==resolve(process.env.TMPDIR)||!st.isDirectory()||st.uid!==process.getuid?.()||(st.mode&0o077))throw Error("tmpdir");
 sharp.cache(false);sharp.concurrency(1);
 const file=resolve("runtime-assets/pdv/ffmpeg.gz"),a=lstatSync(file);
 if(!a.isFile()||a.size>40*1024*1024||createHash("sha256").update(readFileSync(file)).digest("hex")!=="bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa")throw Error("decoder");
 // Reuse the dedicated Ed25519 installation key, with a different signed
 // message/domain and independent production authorization in the backend.
 const keyPath=join(homedir(),".local/state/monitoria-2d-shadow/key.pem"),keyStat=lstatSync(keyPath);
 if(!keyStat.isFile()||(keyStat.mode&0o077)||keyStat.uid!==process.getuid?.())throw Error("key_permissions");
 const key=createPrivateKey(readFileSync(keyPath));
 const start=Date.now(),cpu=process.cpuUsage();
 const result=await runProductionGalleryWorker(key,{fetch,inspect:inspectPdvUploadedVideo,extract:extractSaleDisplayFrames}),used=process.cpuUsage(cpu);
 console.log(JSON.stringify({...result,elapsedMs:Date.now()-start,cpuUserMs:Math.round(used.user/1000),cpuSystemMs:Math.round(used.system/1000),peakRssKiB:process.resourceUsage().maxRSS}));
}
main().catch(()=>{console.log(JSON.stringify({status:"GALLERY_DEFERRED",stage:"runtime_prerequisite"}));process.exitCode=1;});
