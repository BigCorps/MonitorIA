import test from "node:test";
import assert from "node:assert/strict";
import {attendedSyndata,BOM_PRECO_COUNTER_SCOPE as first} from "../src/pdv-legal/syndata-counter-scope";
test("Syndata: unidade 2 não herda identidades da unidade 1 ou caixa vizinho",()=>{
 const clip={local_module_id:"a9d33d7c-c98c-4199-8de0-3db8fee7caf8",camera_id:"146e60d1-edee-4d7b-8cf0-8943969977b6",agent_id:"366c6849-2646-450a-9f22-4c43afc157ba",terminal_id:"2",zone_id:"7301abfd-2c26-43c1-bbe5-c4327a6463e2"};
 assert.ok(attendedSyndata(first.organizationId,clip));
 assert.ok(attendedSyndata(first.organizationId,{...clip,local_module_id:first.moduleId,camera_id:first.cameraId,agent_id:first.agentId}));
 assert.equal(attendedSyndata("other",clip),false);
 for(const key of Object.keys(clip))assert.equal(attendedSyndata(first.organizationId,{...clip,[key]:"1"}),false);
});
