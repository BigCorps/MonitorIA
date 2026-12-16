import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {managedAssistedSetupState} from "../src/lib/managed-assisted-setup";

const one="11111111-1111-4111-8111-111111111111",two="22222222-2222-4222-8222-222222222222";
const good={source:"managed_monthly",max_cameras:2,managedOperationalDashboard:true,
 managedMonthly:{version:1,monthlyAmountCents:27990,cameraCount:2,siteCount:1,cameraIds:[one,two]},
 managedAssistedSetup:{version:1,enabled:true,state:"waiting_connection",trialHours:24}};
test("explicit assisted setup permits presentation before subscription, during trial and pending payment",()=>{
 for(const state of ["waiting_connection","trial_active","awaiting_payment"]){
  assert.equal(managedAssistedSetupState({...good,managedAssistedSetup:{...good.managedAssistedSetup,state}},"active"),state);
 }
});
test("normal Standard, existing paid or Syndata accounts do not implicitly enter new mode",()=>{
 for(const metadata of [null,{}, {syndataAssistedSetup:true},{...good,managedAssistedSetup:undefined},{...good,managedOperationalDashboard:false},{...good,source:"other"}])
  assert.equal(managedAssistedSetupState(metadata,"active"),null);
});
test("invalid scope, revoked authorization, account status and duration fail closed",()=>{
 for(const metadata of [{...good,max_cameras:1},{...good,managedMonthly:{...good.managedMonthly,cameraIds:[one,one]}},
  {...good,managedMonthly:{...good.managedMonthly,cameraIds:[one,"not-uuid"]}},
  {...good,managedMonthly:{...good.managedMonthly,siteCount:3}},
  {...good,managedMonthly:{...good.managedMonthly,monthlyAmountCents:0}},
  {...good,managedAssistedSetup:{...good.managedAssistedSetup,enabled:false}},
  {...good,managedAssistedSetup:{...good.managedAssistedSetup,trialHours:48}}])
  assert.equal(managedAssistedSetupState(metadata,"active"),null);
 for(const state of ["suspended","cancelled",null])assert.equal(managedAssistedSetupState(good,state),null);
});
test("both presentation gates recognize authorized setup; dashboard skips first-run side effects",()=>{
 const state=readFileSync("src/lib/standard-onboarding-state.ts","utf8");
 const page=readFileSync("app/dashboard/page.tsx","utf8");
 const billing=readFileSync("src/lib/managed-billing.ts","utf8");
 assert.match(state,/if \(managedAssistedSetupState\(account.data\?\.metadata, account.data\?\.status\)\) return fallback/);
 assert.match(page,/managed\?\.assistedSetup \? Promise\.resolve\(null\) : getFirstRunStatusAction\(\)/);
 assert.match(page,/if \(firstRun && !assistedSetup && !managedOperational/);
 assert.match(billing,/managedAssistedSetupState\(r.data\?\.metadata,r.data\?\.status\)/);
 assert.match(page,/Seu teste de 24 horas começa após a confirmação da conexão/);
});
