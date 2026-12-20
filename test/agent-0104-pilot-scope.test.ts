import assert from "node:assert/strict";
import test from "node:test";
import { isAgentInV104EnrollmentPilot, isAgentAllowedV104Enrollment, installationControlAvailability } from "../src/lib/agent-installation-rollout";

const pilot = "6a933147-77ba-4b44-8b90-a52dd119bad3";
const other = "bd743db9-5448-4f52-a2b4-e2cf64d38ff6";

test("pilot selection fails closed and requires an exact installation UUID", () => {
  for (const configured of ["", " ", "*", pilot + ",*", pilot + ",", "not-a-uuid", pilot.slice(0, -1)]) {
    assert.equal(isAgentInV104EnrollmentPilot(pilot, configured), false, configured);
  }
  assert.equal(isAgentInV104EnrollmentPilot(pilot, other), false);
  assert.equal(isAgentInV104EnrollmentPilot("", pilot), false);
  assert.equal(isAgentInV104EnrollmentPilot(pilot, pilot), true);
  assert.equal(isAgentInV104EnrollmentPilot(pilot, ` ${other}, ${pilot.toUpperCase()} `), true);
});

test("public enrollment scope is explicit and does not accept malformed identities", () => {
  for (const flag of [undefined, "false", "1", "TRUE", " true "]) {
    assert.equal(isAgentAllowedV104Enrollment(other, flag, pilot), false);
  }
  assert.equal(isAgentAllowedV104Enrollment(pilot, "false", pilot), true);
  assert.equal(isAgentAllowedV104Enrollment(other, "true", pilot), true);
  for (const id of ["", "*", "not-uuid"]) assert.equal(isAgentAllowedV104Enrollment(id, "true", pilot), false);
});

test("1.0.9 enrollment control is explicitly scoped, and 1.0.4 gates are unchanged", () => {
 const enabled = {canEnroll:true,canRecover:false};
 const disabled = {canEnroll:false,canRecover:false};
 assert.deepEqual(installationControlAvailability({id:pilot,version:"1.0.9"},"true","true","false",pilot),enabled);
 assert.deepEqual(installationControlAvailability({id:other,version:"1.0.9"},"true","true","true",pilot),disabled);
 assert.deepEqual(installationControlAvailability({id:pilot,version:"1.0.9"},"false","true","true",pilot),disabled);
 assert.deepEqual(installationControlAvailability({id:pilot,version:"1.0.9"},"true","false","true",pilot+",*"),disabled);
 assert.deepEqual(installationControlAvailability({id:other,version:"1.0.4"},"true","true","true",pilot),{canEnroll:true,canRecover:true});
 assert.deepEqual(installationControlAvailability({id:pilot,version:"1.0.4"},"false","true","false",pilot),{canEnroll:false,canRecover:true});
 assert.deepEqual(installationControlAvailability({id:pilot,version:"1.0.8"},"true","true","true",pilot),disabled);
});
