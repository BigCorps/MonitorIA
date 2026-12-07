import assert from "node:assert/strict";
import test from "node:test";
import { candidateCameraRights, candidateCameraRightsForScope } from "../src/billing/camera-rights-candidate";

test("mixed plans never grant notices, PDV or advanced reports to another camera", () => {
  const rows = candidateCameraRightsForScope(["a", "b", "c", "d", "missing", "a"], {
    a: { planCode: "basic", processing: "local", noticesAddOn: false },
    b: { planCode: "standard", processing: "cloud", noticesAddOn: true },
    c: { planCode: "intensive", processing: "local", noticesAddOn: false },
    d: { planCode: "off", processing: "local", noticesAddOn: true },
    otherOrganization: { planCode: "intensive", processing: "local", noticesAddOn: true },
  });
  assert.deepEqual(rows.map(r => [r.cameraId,r.monitoring,r.notices,r.pdv,r.advancedReports,r.evidenceDays]), [
    ["a",true,false,false,false,3], ["b",true,true,false,false,3], ["c",true,true,true,true,30], ["d",false,false,false,false,0],
  ]);
});

test("cloud is unavailable in basic; no monitoring always means no candidate rights", () => {
  assert.equal(candidateCameraRights({ planCode: "basic", processing: "cloud", noticesAddOn: true }), null);
  assert.equal(candidateCameraRights({ planCode: "off", processing: "cloud", noticesAddOn: true })?.search, false);
  assert.equal(candidateCameraRights({ planCode: "standard", processing: "local", noticesAddOn: false })?.evidenceDays, 30);
  assert.equal(candidateCameraRights({ planCode: "intensive", processing: "cloud", noticesAddOn: false })?.noticesIncluded, true);
});
