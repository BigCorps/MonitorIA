import test from "node:test";
import assert from "node:assert/strict";
import {checkoutGrantAllowed,clipMatchesLocalCheckout} from "../src/pdv-legal/local-checkout-scope-policy";

const left={branchId:"37766",terminalId:"8CFE728B0857",zoneIds:["left","old-left"]};
const right={branchId:"37766",terminalId:"FC77706E2048",zoneIds:["right"]};
const scopes=[left,right];
const clip=(terminal_id:string,zone_id:string,branch_code="37766")=>({branch_code,terminal_id,zone_id});

test("two checkout terminals use only their own current and historical zone",()=>{
 assert.equal(clipMatchesLocalCheckout(scopes,clip(left.terminalId,"left")),true);
 assert.equal(clipMatchesLocalCheckout(scopes,clip(left.terminalId,"old-left")),true);
 assert.equal(clipMatchesLocalCheckout(scopes,clip(right.terminalId,"right")),true);
 assert.equal(clipMatchesLocalCheckout(scopes,clip(left.terminalId,"right")),false);
 assert.equal(clipMatchesLocalCheckout(scopes,clip(right.terminalId,"old-left")),false);
 assert.equal(clipMatchesLocalCheckout(scopes,clip(left.terminalId,"left","37652")),false);
 assert.equal(clipMatchesLocalCheckout(scopes,clip("FFFFFFFFFFFF","left")),false);
});
test("legacy terminals require their existing authorization",()=>{
 assert.equal(checkoutGrantAllowed(left,"site",[],true),true);
 assert.equal(checkoutGrantAllowed(left,"site",[],false),false);
});
test("official branch authorization cannot fall back to legacy after revocation",()=>{
 const row={branch_code:"37766",site_id:"site",terminal_ids:[left.terminalId,right.terminalId],status:"enabled",capture_enabled:true};
 assert.equal(checkoutGrantAllowed(left,"site",[row],false),true);
 assert.equal(checkoutGrantAllowed(right,"site",[row],false),true);
 assert.equal(checkoutGrantAllowed(left,"site",[{...row,capture_enabled:false}],true),false);
 assert.equal(checkoutGrantAllowed(left,"site",[{...row,status:"paused"}],true),false);
 assert.equal(checkoutGrantAllowed(left,"other",[row],true),false);
 assert.equal(checkoutGrantAllowed(left,"site",[{...row,terminal_ids:[right.terminalId]}],true),false);
});
test("single checkout remains scoped like the Potengi pilot",()=>{
 const one={branchId:"37652",terminalId:"F637752276F0",zoneIds:["potengi"]};
 assert.equal(clipMatchesLocalCheckout([one],clip(one.terminalId,"potengi","37652")),true);
 assert.equal(clipMatchesLocalCheckout([one],clip(left.terminalId,"potengi","37652")),false);
});
