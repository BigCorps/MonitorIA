import {build} from "esbuild";
import {mkdirSync,writeFileSync,copyFileSync,readFileSync} from "node:fs";
import {resolve,join} from "node:path";
import {createHash} from "node:crypto";
// Use the existing, already-homologated worker installation and locked Sharp
// dependencies. No new dependency installation or decoder download.
const root=process.cwd(),dir=resolve(process.argv[2]??"");
if(process.argv.length!==3||dir===root)throw Error("output_directory_required");
mkdirSync(dir,{recursive:true,mode:0o700});
const result=await build({absWorkingDir:root,entryPoints:["scripts/ops/phase2d-gallery-once.ts"],bundle:true,platform:"node",target:"node22",format:"cjs",external:["sharp"],write:false,logLevel:"silent",legalComments:"eof",minify:true});
if(result.outputFiles.length!==1)throw Error("bundle");
writeFileSync(join(dir,"production-worker.cjs"),result.outputFiles[0].contents,{mode:0o600});
copyFileSync(join(root,"scripts/ops/phase2d-gallery-production.sh"),join(dir,"production.sh"));
const files=["production-worker.cjs","production.sh"];
writeFileSync(join(dir,"SHA256SUMS.production"),files.map(f=>createHash("sha256").update(readFileSync(join(dir,f))).digest("hex")+"  "+f).join("\n")+"\n",{mode:0o600});
