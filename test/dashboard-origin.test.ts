import test from "node:test";
import assert from "node:assert/strict";
import { dashboardContextRequiresLogin, dashboardOriginRedirect, dashboardSessionRecoveryUrl, parseDashboardContext } from "../src/lib/dashboard-origin";
const id="11111111-1111-4111-8111-111111111111";
test("canonical routing depends on validated selected organization, preserving deep links",()=>{
 const vip=parseDashboardContext({organizationId:id,variant:"vip",selectionRequired:false})!;
 assert.equal(dashboardOriginRedirect("https://monitoria.cam/dashboard/avisos?tab=rules",vip,true)?.href,"https://vip.monitoria.cam/dashboard/avisos?tab=rules");
 assert.equal(dashboardOriginRedirect("https://vip.monitoria.cam/dashboard/avisos",vip,true),null);
 assert.equal(dashboardOriginRedirect("https://monitoria.cam/auth/mfa?next=/dashboard",vip,true),null);
 assert.equal(dashboardOriginRedirect("https://monitoria.cam/",vip,true),null);
 assert.equal(dashboardOriginRedirect("https://preview.vercel.app/dashboard",vip,true),null);
 const standard={...vip,variant:"standard" as const};
 assert.equal(dashboardOriginRedirect("https://vip.monitoria.cam/dashboard",standard,true)?.href,"https://monitoria.cam/dashboard");
 assert.equal(dashboardOriginRedirect("https://monitoria.cam/avisos/e/"+id,vip,true)?.host,"vip.monitoria.cam");
});
test("unselected multiple memberships and malformed metadata do not select an origin",()=>{
 const ambiguous=parseDashboardContext({organizationId:null,variant:null,selectionRequired:true})!;
 assert.equal(dashboardOriginRedirect("https://monitoria.cam/dashboard",ambiguous,true),null);
 assert.equal(parseDashboardContext({organizationId:id,variant:"VIP",selectionRequired:false}),null);
 assert.equal(parseDashboardContext({organizationId:"foreign",variant:"vip",selectionRequired:false}),null);
});

test("revoked dashboard session recovers through login without bypassing MFA or other failures",()=>{
 assert.equal(dashboardContextRequiresLogin({code:"P0001",message:"authentication_required"}),true);
 for (const error of [null,undefined,{}, {code:"PGRST202",message:"authentication_required"},{code:"P0001",message:"other_error"},{code:"57014",message:"statement timeout"},{code:"",message:"fetch failed"}]) {
   assert.equal(dashboardContextRequiresLogin(error),false);
 }
 const ordinary=dashboardSessionRecoveryUrl("https://monitoria.cam/dashboard?tab=events");
 assert.equal(ordinary.origin,"https://monitoria.cam");
 assert.equal(ordinary.pathname,"/login");
 assert.equal(ordinary.searchParams.get("next"),"/dashboard?tab=events");
 const vip=dashboardSessionRecoveryUrl("https://vip.monitoria.cam/avisos/e/"+id+"?source=push");
 assert.equal(vip.origin,"https://monitoria.cam");
 assert.equal(vip.pathname,"/login");
 assert.equal(vip.searchParams.get("next"),"/avisos/e/"+id+"?source=push");
});
