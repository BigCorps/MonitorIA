import {build} from "esbuild";
import {readFileSync,writeFileSync,mkdirSync,copyFileSync} from "node:fs";
import {resolve,join} from "node:path";
import {createHash} from "node:crypto";

export async function makePhase2dShadowKit(output){
 const root=process.cwd(),dir=resolve(output);mkdirSync(dir,{recursive:true,mode:0o700});
 const lock=JSON.parse(readFileSync(join(root,"package-lock.json"),"utf8"));
 const pkg={name:"monitoria-2d-shadow-pilot",version:"1.0.0",private:true,dependencies:{sharp:"0.35.5"}};
 const packages={"":{name:pkg.name,version:pkg.version,dependencies:pkg.dependencies}};
 function add(name){
  const key="node_modules/"+name;if(packages[key])return;
  const entry=lock.packages[key];if(!entry?.version||!entry?.integrity||!entry?.resolved?.startsWith("https://registry.npmjs.org/"))throw Error("unlocked_dependency");
  // Preserve package-lock integrity, platform constraints and optional deps;
  // root dev markers are not relevant to this production-only closure.
  const {dev,devOptional,...rest}=entry;packages[key]=rest;
  for(const dep of Object.keys({...entry.dependencies,...entry.optionalDependencies}))add(dep);
 }
 add("sharp");if(packages["node_modules/sharp"].version!==pkg.dependencies.sharp)throw Error("sharp_version");
 const compiled=await build({absWorkingDir:root,entryPoints:["scripts/ops/phase2d-shadow-once.ts"],bundle:true,platform:"node",target:"node22",format:"cjs",external:["sharp"],write:false,logLevel:"silent",legalComments:"eof",minify:true});
 if(compiled.outputFiles.length!==1)throw Error("bundle");
 const bundle=compiled.outputFiles[0].contents;
 writeFileSync(join(dir,"worker.cjs"),bundle,{mode:0o600});
 writeFileSync(join(dir,"package.json"),JSON.stringify(pkg,null,2)+"\n",{mode:0o600});
 writeFileSync(join(dir,"package-lock.json"),JSON.stringify({name:pkg.name,version:pkg.version,lockfileVersion:3,requires:true,packages},null,2)+"\n",{mode:0o600});
 copyFileSync(join(root,"scripts/vendor-pdv-decoder.mjs"),join(dir,"vendor-pdv-decoder.mjs"));
 copyFileSync(join(root,"scripts/ops/phase2d-shadow-pilot.sh"),join(dir,"pilot.sh"));
 return {bundleSha256:createHash("sha256").update(bundle).digest("hex"),packageCount:Object.keys(packages).length-1};
}
if(process.argv[1]&&resolve(process.argv[1])===new URL(import.meta.url).pathname){
 if(process.argv.length!==3)throw Error("output_directory_required");
 console.log(JSON.stringify(await makePhase2dShadowKit(process.argv[2])));
}
