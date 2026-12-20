import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createHash} from "node:crypto";

// The artifact delivered to the VM must be built from the exact source and
// npm lock qualified here; not a separately hand-written media decoder.
test("2D one-shot kit: reproducible worker, exact sharp dependency closure and synthetic preflight",{timeout:90000},()=>{
 const d=mkdtempSync(join(tmpdir(),"phase2d-kit-test-"));
 try{
  const root=process.cwd(),kit=join(d,"kit"),scratch=join(d,"private");mkdirSync(scratch,{mode:0o700});
  const out=JSON.parse(execFileSync(process.execPath,["scripts/ops/package-phase2d-shadow.mjs",kit],{timeout:15000,encoding:"utf8"}));
  const bundle=readFileSync(join(kit,"worker.cjs"));
  assert.equal(createHash("sha256").update(bundle).digest("hex"),"7ae615fc265e00389f935f78e0e2a5960ad8ffaf96e5c22d5a6f3850cfaeb388");
  assert.equal(out.bundleSha256,"7ae615fc265e00389f935f78e0e2a5960ad8ffaf96e5c22d5a6f3850cfaeb388");
  assert.equal(out.packageCount,32);
  const lock=JSON.parse(readFileSync(join(kit,"package-lock.json"),"utf8"));
  const canonical=JSON.parse(readFileSync("package-lock.json","utf8"));
  for(const [name,v] of Object.entries(lock.packages) as [string,{integrity:string;version:string}][])if(name){assert.equal(v.integrity,canonical.packages[name].integrity);assert.equal(v.version,canonical.packages[name].version);}
  // CI has the canonical provisioned asset and Node 22. No signed calls to production.
  if(existsSync("runtime-assets/pdv/ffmpeg.gz")){
   assert.ok(process.version.startsWith("v22."));
   symlinkSync(resolve("runtime-assets"),join(kit,"runtime-assets"),"dir");symlinkSync(join(root,"node_modules"),join(kit,"node_modules"),"dir");
   const result=JSON.parse(execFileSync(process.execPath,["--max-old-space-size=128",join(kit,"worker.cjs"),"--preflight"],{cwd:kit,env:{PATH:"/usr/bin:/bin",TMPDIR:scratch,LANG:"C",HOME:d,NODE_ENV:"production"},timeout:65000,encoding:"utf8"}));
   assert.deepEqual(result,{status:"SHADOW_RUNTIME_READY",decoder:"verified",galleryFrames:3,customerReads:0,customerWrites:0});
  }else if(process.env.CI==="true")assert.fail("canonical decoder required in CI");
 }finally{rmSync(d,{recursive:true,force:true});}
});
