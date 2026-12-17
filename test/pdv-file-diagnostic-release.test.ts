import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {readDiagnosticMultipart} from "../src/pdv/diagnostic-multipart";
const read=(path:string)=>readFileSync(path,"utf8");

test("diagnostic is available to administrators before cameras are connected, daily import stays locked by default",()=>{
 const page=read("app/dashboard/integrations/page.tsx");
 assert.match(page,/const canManage = \["owner", "admin"\]\.includes\(organization\.role\)/);
 assert.match(page,/\{canManage \? <>\s*<SalesFileDiagnostic/);
 assert.match(page,/eq\("organization_id", organization\.id\)/);
 assert.match(page,/Aguardando validação da integração/);
 assert.match(page,/<button type="button" className=\{fileStyles\.primary\} disabled>Carregar relatório<\/button>/);
 assert.match(page,/fileUpload && fileUpload\.modules\.length > 0 \? <SalesFileDailyUpload/);
 assert.match(read("src/lib/sales-file-upload-data.ts"),/if\(!dailyFileUploadEnabled\(\)\)return \{state:"disabled",modules:\[\],configured:false\}/);
 assert.match(read("src/pdv/file-upload-boundary.ts"),/if\(!deps\.enabled\)return error\(/);
 assert.match(read("app/dashboard/layout.tsx"),/"\/dashboard\/integrations"/);
 assert.match(read("app/dashboard/standard-onboarding-frame.tsx"),/href="\/dashboard\/integrations"/);
});
test("diagnostic route uses authenticated tenant, owner/admin check, and no fiscal ingestion",()=>{
 const route=read("app/api/integrations/sales-file-diagnostic/route.ts");
 assert.match(route,/getAuthenticatedUser\(\)/);
 assert.match(route,/getCurrentOrganization\(user\.id\)/);
 assert.match(route,/\["owner","admin"\]\.includes\(org\.role\)/);
 assert.match(route,/if\(action==="preview"\)return reply\(\{report\}\);/);
 assert.match(route,/organization_id:org\.id/);
 assert.match(route,/notifyIntegrationRequest/);
 assert.doesNotMatch(route,/sales_file_receipts|agent_pdv_receipts|storage\.from|sales-file-import/);
});
test("multipart boundary accepts CSV or Excel body without requiring Content-Length",async()=>{
 const data=new FormData(); data.set("provider","Onii"); data.set("file",new File(["ID Venda;Status\n1;Pago"],"sample.csv"));
 const input=new Request("https://monitoria.cam/api/integrations/sales-file-diagnostic",{method:"POST",body:data});
 const parsed=await readDiagnosticMultipart(input);
 assert.ok(parsed.ok);if(parsed.ok){assert.equal(parsed.form.get("provider"),"Onii");assert.equal((parsed.form.get("file") as File).name,"sample.csv");}
});
test("multipart boundary rejects oversized real body even with false Content-Length",async()=>{
 const input=new Request("https://monitoria.cam/api/integrations/sales-file-diagnostic",{method:"POST",headers:{"content-type":"multipart/form-data; boundary=x","content-length":"1"},body:new Uint8Array(766_001)});
 const result=await readDiagnosticMultipart(input);assert.equal(result.ok,false);if(!result.ok)assert.equal(result.status,413);
});
