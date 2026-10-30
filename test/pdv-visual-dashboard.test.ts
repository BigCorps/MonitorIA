import test from "node:test";
import assert from "node:assert/strict";
import {loadStoredVisualResult} from "../src/pdv-legal/visual-dashboard";
test("painel desligado ou sem evidência autorizada nunca faz leitura privilegiada",async()=>{
 let reads=0,auth=0;
 const deps={enabled:false,loadEvidence:async()=>{auth++;return null;},admin:()=>{reads++;throw new Error("not allowed");}};
 assert.equal(await loadStoredVisualResult("org","session",deps),null);assert.equal(auth,0);assert.equal(reads,0);
 deps.enabled=true;
 assert.equal(await loadStoredVisualResult("org","session",deps),null);assert.equal(auth,1);assert.equal(reads,0);
});
