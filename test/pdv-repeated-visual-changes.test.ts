import test from "node:test";
import assert from "node:assert/strict";
import {groupRepeatedVisualChanges} from "../src/pdv-legal/monitoring-timeline";
test("groups only adjacent repeated changes and retains every original record",()=>{
 const items=[{when:"2026-12-03T12:10:00Z",key:"a"},{when:"2026-12-03T12:09:00Z",key:"a"},{when:"2026-12-03T12:08:00Z",key:null},{when:"2026-12-03T12:07:00Z",key:"a"},{when:"2026-12-03T11:50:00Z",key:"a"},{when:"2026-12-03T11:49:00Z",key:"b"}];
 const groups=groupRepeatedVisualChanges(items,i=>i.key);
 assert.deepEqual(groups.map(g=>g.length),[2,1,1,1,1]);
 assert.deepEqual(groups.flat(),items);
});
