import assert from "node:assert/strict";
import test from "node:test";
import { isAgentInV104EnrollmentPilot } from "../src/lib/agent-installation-rollout";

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
