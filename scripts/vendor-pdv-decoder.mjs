// Server-only, pinned decoder. Never download or execute software at request time.
import {mkdir,readFile,writeFile,rename,rm} from "node:fs/promises";
import {resolve} from "node:path";
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {execFileSync} from "node:child_process";
const hash=b=>createHash("sha256").update(b).digest("hex");
const expected="bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa";
const decoded="e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99";
const root=resolve("node_modules/.cache/monitoria-pdv-decoder");
const target=resolve(root,"ffmpeg.gz");
if(process.platform!=="linux"||process.arch!=="x64"){
 if(process.env.VERCEL==="1")throw Error("Unsupported PDV server decoder architecture");
 console.log("[pdv-decoder] local non-Linux-x64; not provisioning server decoder");
 process.exit(0);
}
await mkdir(root,{recursive:true});
let bytes=await readFile(target).catch(()=>null);
if(!bytes||hash(bytes)!==expected){
 const res=await fetch("https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-x64.gz",{signal:AbortSignal.timeout(90_000)});
 if(!res.ok)throw Error("PDV decoder download failed");
 const reader=res.body.getReader();const chunks=[];let n=0;
 for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>40*1024*1024){await reader.cancel();throw Error("PDV decoder size");}chunks.push(value);}
 bytes=Buffer.concat(chunks);
 if(hash(bytes)!==expected)throw Error("PDV decoder SHA-256 mismatch");
 await writeFile(target+".tmp",bytes);await rename(target+".tmp",target);
}
const runtime=resolve("runtime-assets/pdv");
await mkdir(runtime,{recursive:true});
await writeFile(resolve(runtime,"ffmpeg.gz"),bytes);
const raw=gunzipSync(bytes,{maxOutputLength:85*1024*1024});
if(hash(raw)!==decoded)throw Error("PDV decoder executable SHA-256 mismatch");
const check=resolve(root,"ffmpeg-check");
try{
 await writeFile(check,raw,{mode:0o700});
 // Real synthetic MP4 round-trip: no customer media or AI.
 const input=resolve(root,"smoke.mp4"),frame=resolve(root,"smoke.jpg");
 try{
  execFileSync(check,["-nostdin","-loglevel","error","-y","-f","lavfi","-i","color=c=blue:s=320x240:r=12:d=3","-c:v","libx264","-threads","1",input],{timeout:15000,stdio:"pipe"});
  execFileSync(check,["-nostdin","-loglevel","error","-y","-protocol_whitelist","file,pipe","-f","mov","-i",input,"-frames:v","1",frame],{timeout:15000,stdio:"pipe"});
  const jpg=await readFile(frame);if(jpg[0]!==255||jpg[1]!==216||jpg.length<512)throw Error("PDV decoder smoke");
 }finally{await rm(input,{force:true});await rm(frame,{force:true});}
}finally{await rm(check,{force:true});}
console.log("[pdv-decoder] pinned SHA-256 and synthetic MP4 decoding passed");
