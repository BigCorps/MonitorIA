import test from "node:test";
import assert from "node:assert/strict";
import {hasMarketFiscalCoverage,marketAccessPeriod,evaluateMarketJourneyContinuity} from "../src/lib/dreams-market-journey-policy";
const iso=(n:number)=>new Date(Date.UTC(2026,11,15,0,n)).toISOString();
test("requires union of committed windows and delay; gaps do not imply no purchase",()=>{
 const w=[{window_from:iso(0),window_to:iso(6)},{window_from:iso(5),window_to:iso(10)}];
 assert.equal(hasMarketFiscalCoverage(w,iso(1),iso(9),Date.parse(iso(14))),true);
 assert.equal(hasMarketFiscalCoverage(w,iso(1),iso(9),Date.parse(iso(13))),false);
 assert.equal(hasMarketFiscalCoverage([w[0]!,{window_from:iso(7),window_to:iso(10)}],iso(1),iso(9),Date.parse(iso(14))),false);
});
test("only access tags qualified by backend constitute an observed round trip",()=>{
 const entry={started_at:iso(1),ended_at:iso(2),tags:["market_access_entry_observed"]};
 const exit={started_at:iso(4),ended_at:iso(5),tags:["market_access_exit_observed"]};
 assert.equal(marketAccessPeriod([entry,exit],1),"possible_session_roundtrip");
 assert.equal(marketAccessPeriod([entry,exit],2),"unconfirmed");
 assert.equal(marketAccessPeriod([entry],1),"unconfirmed");
 assert.equal(marketAccessPeriod([{...entry,tags:["market_access_roundtrip_observed"]}],1),"same_event_roundtrip");
});

const scene={visiblePersonCount:1,confidence:.9,identityAmbiguity:"low",occlusionLevel:"none"};
const chapter=(id:string,from:number,to:number,tags:string[]=[],scene_complexity:unknown=scene)=>({id,started_at:new Date(Date.parse(iso(0))+from*1000).toISOString(),ended_at:new Date(Date.parse(iso(0))+to*1000).toISOString(),tags,scene_complexity});
const entrance=chapter("e",0,10,["market_access_entry_observed"]);
const middle=chapter("m",30,40);
const departure=chapter("x",60,70,["market_access_exit_observed"]);
test("ordered chapters narrow fiscal interval to observed access; never assert cross-clip identity",()=>{
 const before=chapter("b",-30,-10),after=chapter("a",90,100);
 const r=evaluateMarketJourneyContinuity([after,departure,middle,before,entrance],1,5);
 assert.equal(r.state,"possible_session_roundtrip");
 assert.deepEqual(r.window,{from:entrance.started_at,to:departure.ended_at});
 assert.deepEqual(r.evidence.map(e=>e.id),["e","m","x"]);
});
test("missing or duplicate chapters, multiple visits, gaps and crowds do not qualify",()=>{
 const cases=[
  evaluateMarketJourneyContinuity([entrance,departure],1,3),
  evaluateMarketJourneyContinuity([entrance,entrance,departure],1,3),
  evaluateMarketJourneyContinuity([entrance,middle,departure],2,3),
  evaluateMarketJourneyContinuity([entrance,chapter("later",130,140,["market_access_exit_observed"])],1,2),
  evaluateMarketJourneyContinuity([entrance,{...middle,scene_complexity:{...scene,visiblePersonCount:2}},departure],1,3),
  evaluateMarketJourneyContinuity([entrance,{...middle,scene_complexity:{}},departure],1,3),
  evaluateMarketJourneyContinuity([entrance,middle,departure,chapter("e2",80,90,["market_access_entry_observed"])],1,4),
 ];
 for(const r of cases){assert.equal(r.state,"unconfirmed");assert.equal(r.window,null);}
});
test("single clip roundtrip remains independent of cross-clip assumptions",()=>{
 const clip=chapter("r",20,40,["market_access_entry_observed","market_access_exit_observed","market_access_roundtrip_observed"],{});
 const r=evaluateMarketJourneyContinuity([middle,clip],2,2);
 assert.equal(r.state,"same_event_roundtrip");assert.deepEqual(r.evidence,[clip]);
});
