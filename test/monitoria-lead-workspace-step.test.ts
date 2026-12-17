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
