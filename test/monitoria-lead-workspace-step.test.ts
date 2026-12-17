import assert from "node:assert/strict";
import test from "node:test";
import {leadWorkspaceStep} from "../src/lib/lead-workspace-step";

const user="owner-a";
const organization={id:"org-a",role:"owner"};
for (const product of ["standard","vip"]) {
  test(`${product}: invitation resumes a missing first site, and never activates before it exists`,()=>{
    const invite={status:"active",usable:true,redeemedBy:null,redeemedOrganizationId:null};
    assert.equal(leadWorkspaceStep(invite,user,null,false),"create_workspace");
    assert.equal(leadWorkspaceStep(invite,user,organization,false),"recover_site");
    assert.equal(leadWorkspaceStep(invite,user,organization,true),"activate");
    assert.equal(leadWorkspaceStep(invite,user,{...organization,role:"admin"},false),"recover_site");
    assert.equal(leadWorkspaceStep(invite,user,{...organization,role:"viewer"},false),"site_forbidden");
    const redeemed={status:"redeemed",usable:false,redeemedBy:user,redeemedOrganizationId:organization.id};
    assert.equal(leadWorkspaceStep(redeemed,user,organization,false),"recover_site");
    assert.equal(leadWorkspaceStep(redeemed,user,organization,true),"continue");
    assert.equal(leadWorkspaceStep(redeemed,"different-user",organization,false),"unavailable");
    assert.equal(leadWorkspaceStep(redeemed,user,{id:"other-org",role:"owner"},false),"unavailable");
    assert.equal(leadWorkspaceStep({...redeemed,status:"revoked"},user,organization,false),"unavailable");
    assert.equal(leadWorkspaceStep({...invite,status:"expired",usable:false},user,organization,false),"unavailable");
    assert.equal(leadWorkspaceStep(invite,null,null,false),"authenticate");
  });
}

import {leadWorkspaceFormMatches} from "../src/lib/lead-workspace-step";
import {firstOnboardingWorkspaceId} from "../src/lib/first-onboarding-workspace";

for (const product of ["standard","vip"]) {
 test(`${product}: stale tab, switched session, missing/forged context and initial retry`,()=>{
  const current={id:"org-a",role:"owner"},other={id:"org-b",role:"owner"};
  const form=(expected:string,mode:string,actor=user)=>{
   const data=new FormData();
   data.set("expected_user_id",actor);
   data.set("expected_organization_id",expected);
   data.set("workspace_form_mode",mode);
   return data;
  };
  for (const action of ["workspace","activate"] as const) {
   const recovery=form(current.id,"existing");
   assert.equal(leadWorkspaceFormMatches(recovery,user,current,action),true);
   assert.equal(leadWorkspaceFormMatches(recovery,user,other,action),false);
   assert.equal(leadWorkspaceFormMatches(recovery,user,null,action),false);
   assert.equal(leadWorkspaceFormMatches(recovery,"other-user",current,action),false);
   assert.equal(leadWorkspaceFormMatches(new FormData(),user,current,action),false);
   recovery.append("expected_organization_id",other.id);
   assert.equal(leadWorkspaceFormMatches(recovery,user,current,action),false);
  }
  const id=firstOnboardingWorkspaceId(user);
  const creation=form(id,"create");
  assert.equal(leadWorkspaceFormMatches(creation,user,null,"workspace"),true);
  assert.equal(leadWorkspaceFormMatches(creation,user,{id,role:"owner"},"workspace"),true);
  assert.equal(leadWorkspaceFormMatches(creation,user,{id,role:"admin"},"workspace"),false);
  assert.equal(leadWorkspaceFormMatches(creation,user,other,"workspace"),false);
  assert.equal(leadWorkspaceFormMatches(creation,user,{id,role:"owner"},"activate"),false);
  assert.equal(leadWorkspaceFormMatches(form(other.id,"create"),user,null,"workspace"),false);
 });
}
