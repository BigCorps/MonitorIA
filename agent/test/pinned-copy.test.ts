import assert from "node:assert/strict";
import test from "node:test";
import { allowPinnedRetry, shortPinnedCopy, pinnedVideoArgs } from "../src/v102/pinned-copy.js";

const parts = [1,2].map(n => ({ name: "1700000000000-00000"+n+".ts", modifiedAt:n*3000, bytes:940 }));
test("default off and Linux only", () => {
  assert.ok(!allowPinnedRetry(parts,"linux"));
  assert.ok(!allowPinnedRetry(parts,"win32","1"));
  assert.ok(allowPinnedRetry(parts,"linux","1"));
});
test("no retry across discontinuities or invalid files", () => {
  for (const change of [{bytes:800},{name:"1700000000000-000003.ts"},{name:"1700000000001-000002.ts"},{modifiedAt:14000}]) {
    assert.ok(!allowPinnedRetry([parts[0]!,{...parts[1]!,...change}],"linux","1"));
  }
});
test("short copies only, including actual retry measurements", () => {
  for (const [duration,actual] of [[188,183.27],[57,53.2],[186,181.11]] as const) assert.ok(shortPinnedCopy(duration,actual));
  for (const [duration,actual] of [[188,185.23],[188,186.57],[57,55.13],[57,56.4],[186,182.84],[186,182],[57,NaN]] as const) assert.ok(!shortPinnedCopy(duration,actual));
});
test("bounded variable-rate encode", () => {
  const args=pinnedVideoArgs();
  assert.equal(args[args.indexOf("-threads")+1],"1");
  assert.ok(args.includes("vfr") && !args.includes("-r"));
});
