import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const read=(path:string)=>readFile(new URL("../"+path,import.meta.url),"utf8");
test("private PDV receipt media cannot be served without organization/receipt/zone entitlement",async()=>{
 const video=await read("app/api/pdv/sale-clips/[clipId]/route.ts");
 const photo=await read("app/api/pdv/sale-clips/[clipId]/frame/route.ts");
 for(const source of [video,photo]){
  assert.match(source,/getAuthenticatedUser/);
  assert.match(source,/getCurrentOrganization/);
  assert.match(source,/pdv_legal_sale_records/);
  assert.match(source,/pdv_legal_camera_bindings/);
  assert.match(source,/camera_entitlements/);
  assert.match(source,/process\.env\.PDV_SALE_CLIPS_ENABLED/);
  assert.match(source,/Cache-Control":"private, no-store"/);
 }
 const ingress=await read("app/api/agent/pdv/sale-clips/pending/route.ts");
 assert.match(ingress,/authenticateAgent/);
 assert.match(ingress,/loadIntegrationAssignmentGroups/);
 assert.match(ingress,/onConflict:"organization_id,branch_code,terminal_id,sale_id,part_index"/);
 assert.match(ingress,/eq\("agent_id",agent\.id\)/);
 assert.match(ingress,/claimToken=randomUUID/);
 const completion=await read("app/api/agent/pdv/sale-clips/[requestId]/complete/route.ts");
 assert.match(completion,/lease_expires_at/);
 assert.match(completion,/incomplete_video/);
 assert.match(completion,/video_not_uploaded|media_not_uploaded/);
});

test("official clip recovery and multipart manifest explicitly reject local-module rows",async()=>{
 const reconciliation=await read("src/pdv-legal/sale-clip-reconciliation.ts");
 assert.match(reconciliation,/eq\("terminal_id",binding\.terminalId\)\.is\("local_module_id",null\)/);
 assert.match(reconciliation,/eq\("status","ready"\)\.is\("local_module_id",null\)/);
 const multipart=await read("src/pdv-legal/multipart-v4.ts");
 assert.match(multipart,/eq\("camera_id",s\.camera\)\.is\("local_module_id",null\)\.eq\("part_index",0\)/);
 assert.match(multipart,/eq\("sale_id",a\.sale_id\)\.is\("local_module_id",null\)\.eq\("agent_id",s\.agent\)\.eq\("camera_id",s\.camera\)\.eq\("zone_id",a\.zone_id\)/);
});
test("Agent 1.0.9 enrollment UI preserves the explicit allowlist and old recovery gate",async()=>{
 const installer=await read("app/dashboard/installer/page.tsx");
 assert.match(installer,/agent\.version === "1\.0\.9" && isAgentInV104EnrollmentPilot\(agent\.id\)/);
 assert.match(installer,/canEnroll=\{process\.env\.AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED === "true"/);
 assert.match(installer,/canRecover=\{agent\.version === "1\.0\.4" && process\.env\.AGENT_V104_INSTALLATION_RECOVERY_ENABLED === "true"\}/);
});
