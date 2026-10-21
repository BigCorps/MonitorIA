import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";
import {z} from "zod";
const id="11111111-1111-4111-8111-111111111111",org="22222222-2222-4222-8222-222222222222";
function subject(role:string|null="owner",exists=true){
 const calls:any[]=[],db={from(table:string){const filters:any={};calls.push({table,filters});const q:any={select(){return q},eq(k:string,v:any){filters[k]=v;return q},maybeSingle:async()=>({data:table==="organization_members"?(role?{role}:null):(exists?{organization_id:org}:null),error:null})};return q;},async rpc(name:string,args:any){calls.push({name,args});return {data:org,error:null};}};
 const output=ts.transpileModule(readFileSync(new URL("../app/dashboard/entregas/target-action.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports:any={};runInNewContext(output,{exports,require:(name:string)=>{
 if(name==="zod")return {z};if(name==="next/navigation")return {redirect:(path:string)=>{throw Error("redirect:"+path)}};
 if(name==="@/src/lib/auth")return {requireAuthenticatedUser:async()=>({id:"user-a"})};if(name==="@/src/lib/supabase/server")return {createClient:async()=>db};throw Error(name);
 }});
 return {open:exports.openServiceTarget,calls};
}
test("switching reminder organization rechecks object and owner/admin, then uses existing session-aware selector",async()=>{
 const f=subject(),form=new FormData();form.set("id",id);form.set("kind","invoice");await assert.rejects(()=>f.open(form),new RegExp("redirect:/dashboard/billing"));
 const membership=f.calls.find(c=>c.table==="organization_members");assert.equal(membership.filters.user_id,"user-a");assert.equal(membership.filters.organization_id,org);assert.equal(f.calls.find(c=>c.name)?.args.p_organization,org);
});
test("viewer, missing membership and inaccessible target cannot switch context",async()=>{
 for(const [role,exists] of [["viewer",true],[null,true],["owner",false]] as const){const f=subject(role,exists),form=new FormData();form.set("id",id);form.set("kind","report");await assert.rejects(()=>f.open(form),/redirect:\/dashboard$/);assert.equal(f.calls.some(c=>c.name),false);}
});
