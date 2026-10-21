import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";
function subject(exact:any){
 const seen:any[]=[],listed={id:"recent",invoice_number:"FAT-RECENT",status:"open",total_cents:5000};
 const db={from(table:string){const filters:any={};seen.push({table,filters});const q:any={select(){return q},eq(k:string,v:any){filters[k]=v;return q},order(){return q},limit(){return q},async maybeSingle(){return {data:table==="billing_invoices"?exact:null,error:null}},then(resolve:any){return Promise.resolve({data:table==="billing_invoices"?[listed]:[],error:null}).then(resolve)}};return q;}};
 const source=readFileSync(new URL("../src/lib/billing-payment-data.ts",import.meta.url),"utf8");
 const output=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports:any={};runInNewContext(output,{exports,require:(name:string)=>{assert.equal(name,"@/src/lib/supabase/server");return {createClient:async()=>db}}});
 return {get:exports.getBillingDashboardData,seen};
}
test("requested reminder invoice outside first 24 is fetched by both invoice and organization",async()=>{
 const f=subject({id:"older",invoice_number:"FAT-OLD",status:"open",total_cents:3990});const r=await f.get("org-a","older");assert.equal(r.selectedInvoice.id,"older");const lookup=f.seen.find(q=>q.filters.id==="older");assert.equal(lookup.filters.organization_id,"org-a");
});
test("unknown or cross-organization reminder never falls back to another payable invoice",async()=>{
 const f=subject(null);const r=await f.get("org-a","org-b-invoice");assert.equal(r.selectedInvoice,null);assert.equal(f.seen.some(q=>q.table==="billing_pix_payments"),false);
});
