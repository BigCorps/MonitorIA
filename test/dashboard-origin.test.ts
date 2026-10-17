import test from "node:test";
import assert from "node:assert/strict";
import { dashboardOriginRedirect, parseDashboardContext } from "../src/lib/dashboard-origin";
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
