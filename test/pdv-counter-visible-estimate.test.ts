import test from "node:test";
import assert from "node:assert/strict";
import {estimateSimultaneouslyVisibleItems,maximumVisibleEstimate} from "../src/pdv-legal/counter-visible-estimate";
const ids=Array.from({length:4},(_,i)=>"00000000-0000-4000-8000-"+String(i+1).padStart(12,"0"));
const obs=(counts:number[])=>({version:1,sessionActivity:"checkout",tracks:[],uncertainties:["identity_ambiguous"],counterSnapshots:counts.map((n,i)=>({evidenceId:ids[i],visibleItems:n,confidence:.95}))});
test("eight simultaneously visible cans despite uncertain trajectories",()=>{
 assert.equal(estimateSimultaneouslyVisibleItems(obs([8,8,7,7]),ids),8);
 assert.equal(estimateSimultaneouslyVisibleItems(obs([8,7]),ids),null);
 assert.equal(estimateSimultaneouslyVisibleItems(obs([8,8]),ids.slice(0,1)),null);
 assert.equal(estimateSimultaneouslyVisibleItems({...obs([8,8]),sessionActivity:"uncertain"},ids),null);
 const duplicated=obs([8,8]);duplicated.counterSnapshots[1]!.evidenceId=ids[0];
 assert.equal(estimateSimultaneouslyVisibleItems(duplicated,ids),null);
 assert.equal(maximumVisibleEstimate([8,8,5]),8);
 assert.equal(maximumVisibleEstimate([null,undefined]),null);
});
