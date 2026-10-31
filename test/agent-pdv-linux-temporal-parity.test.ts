import assert from "node:assert/strict";
import test from "node:test";
import { configurePdvPilotEnvironment, pdvPilotPackageInfo } from "../agent/src/integrations/pilot-package";
import { pdvCaptureMode } from "../agent/src/integrations/capture-mode";
import { getAgentPlan } from "../agent/src/plans";

test("Linux and Windows diagnostic pilot use the exact same gated PDV temporal entrypoint", () => {
  const environment: Record<string, string | undefined> = {};
  assert.equal(pdvCaptureMode(environment), "off");
  configurePdvPilotEnvironment(environment);
  assert.equal(pdvCaptureMode(environment), "activity");
  assert.equal(environment.MONITORIA_PDV_TEMPORAL_ENABLED, "true");
  assert.equal(environment.MONITORIA_PDV_ACTIVITY_ENABLED, "true");
  assert.equal(environment.MONITORIA_PDV_TIMING_ENABLED, "false");
  assert.equal(environment.MONITORIA_PDV_SOURCE_TIMING_ENABLED, "false");
  assert.equal(environment.MONITORIA_INTEGRATIONS_EXPERIMENTAL, "false");
  const status = pdvPilotPackageInfo(environment);
  assert.equal(status.diagnosticOnly, true);
  assert.equal(status.productionReconciliationReady, false);
});

test("ordinary Intensive events remain four images, not PDV temporal sequences", () => {
  assert.equal(getAgentPlan("intensive").maximumFrames, 4);
  assert.equal(getAgentPlan("standard").maximumFrames, 3);
});
