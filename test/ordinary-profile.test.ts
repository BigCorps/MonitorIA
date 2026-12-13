import test from "node:test";
import assert from "node:assert/strict";
import { buildOrdinaryProfile, ordinaryProfileAgentAllowed } from "../src/lib/ordinary-profile";

const input = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  cameraId: "22222222-2222-4222-8222-222222222222",
  profile: { id: "33333333-3333-4333-8333-333333333333", version: 2,
    environment_description: "Loja e caixa", monitoring_goals: ["Observar circulação"],
    ignore_instructions: [], profile_metadata: { operationalContext: "commerce" } },
  timezone: "America/Sao_Paulo", intelligenceMode: "checkout", sceneDensity: "normal",
  zones: [{ id: "44444444-4444-4444-8444-444444444444", name: "Exclusão fiscal",
    zone_type: "ignore", polygon: [{x:0,y:0},{x:1,y:0},{x:1,y:1}],
    person_role_hint: "none", description: "Área de conferência de produtos" }],
};

test("projects the current profile into the existing Inference adapter shape", () => {
  const output = buildOrdinaryProfile(input);
  assert.equal(output.profile.version, 2);
  assert.equal(output.profile.cameraId, input.cameraId);
  assert.equal(output.profile.organizationId, input.organizationId);
  assert.equal(output.profile.zones[0]?.zone_type, "ignore");
  assert.deepEqual(output.profile.zones[0]?.polygon, input.zones[0]?.polygon);
  assert.equal(output.profile.intelligenceMode, "checkout");
  assert.equal(output.profile.operationalContext, "commerce");
  assert.match(output.revision, /^[a-f0-9]{64}$/);
});

test("revision is deterministic and invalidates on profile, zone or runtime change", () => {
  const original = buildOrdinaryProfile(input).revision;
  assert.equal(buildOrdinaryProfile(input).revision, original);
  assert.notEqual(buildOrdinaryProfile({...input, profile:{...input.profile,version:3}}).revision, original);
  assert.notEqual(buildOrdinaryProfile({...input, zones:[{...input.zones[0]!,name:"Novo nome"}]}).revision, original);
  assert.notEqual(buildOrdinaryProfile({...input, sceneDensity:"high"}).revision, original);
});

test("rejects malformed polygons rather than silently changing them", () => {
  assert.throws(() => buildOrdinaryProfile({...input,zones:[{...input.zones[0]!,polygon:[{x:2,y:0},{x:0,y:1},{x:0,y:0}]}]}));
});


test("ordinary profile pilot is fail closed and limited to configured agent identities", () => {
  const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  assert.equal(ordinaryProfileAgentAllowed(first, undefined), false);
  assert.equal(ordinaryProfileAgentAllowed(first, " , "), false);
  assert.equal(ordinaryProfileAgentAllowed(first, "*"), false);
  assert.equal(ordinaryProfileAgentAllowed(first, second), false);
  assert.equal(ordinaryProfileAgentAllowed(first, first + ", " + second), true);
  assert.equal(ordinaryProfileAgentAllowed(second, first + ", " + second), true);
  assert.equal(ordinaryProfileAgentAllowed(first, first + "extra"), false);
});
