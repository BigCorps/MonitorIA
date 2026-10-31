import test from 'node:test';import assert from 'node:assert/strict';
import {resolveTemporalZone,parseTemporalZone,temporalZonesIntersect} from '../src/pdv-legal/temporal-zone';
import {loadIntegrationCaptureSlots} from '../src/pdv-legal/integration-capture-zones';
import {crossZoneFixture,syntheticId as id} from './fixtures/pdv-cross-zone-continuity';
const f=crossZoneFixture(),org=id(1),profile=id(9),service=f.life.zone.polygon;
function admin(ignores:unknown,error:unknown=null){const reads:any[]=[];return {reads,from(table:string){const filters:any={};reads.push({table,filters});const q:any={select:()=>q,eq:(k:string,v:unknown)=>{filters[k]=v;return q;},limit:(n:number)=>{filters.limit=n;return q;},abortSignal:()=>q,maybeSingle:async()=>({error:null,data:table==='camera_profiles'?{id:profile}:{zone_type:'service',camera_profile_id:profile,polygon:service}}),then:(resolve:any)=>Promise.resolve({data:ignores,error}).then(resolve)};return q;}};}
const ignored=(polygon:unknown)=>({id:id(70),organization_id:org,camera_profile_id:profile,zone_type:'ignore',polygon});
test('ignore intersection, containment and shared border block service capability rather than leaking excluded pixels',async()=>{for(const polygon of [[{x:.2,y:.2},{x:.6,y:.2},{x:.6,y:.6},{x:.2,y:.6}],[{x:.1,y:.1},{x:.2,y:.1},{x:.2,y:.2},{x:.1,y:.2}],[{x:.45,y:0},{x:.7,y:0},{x:.7,y:1},{x:.45,y:1}],service])assert.equal(await resolveTemporalZone(admin([ignored(polygon)]) as any,f.life.sequence),null);});
test('known disjoint or known empty ignore set preserves service; every read is tenant/profile scoped and bounded',async()=>{for(const rows of [[],[ignored([{x:.6,y:0},{x:1,y:0},{x:1,y:1},{x:.6,y:1}])]]){const db=admin(rows);assert.ok(await resolveTemporalZone(db as any,f.life.sequence));const filters=db.reads.at(-1)!.filters;assert.equal(filters.organization_id,org);assert.equal(filters.camera_profile_id,profile);assert.equal(filters.zone_type,'ignore');assert.equal(filters.limit,101);}});
test('unknown exclusions, malformed geometry, foreign profile/tenant and overflow cannot become zero ignores',async()=>{for(const [rows,error]of [[null,null],[[],{code:'PGRST202'}],[[ignored([{x:0,y:0},{x:1,y:1},{x:0,y:1},{x:1,y:0}])],null],[[{...ignored(service),organization_id:id(99)}],null],[[{...ignored(service),camera_profile_id:id(99)}],null],[Array(101).fill(ignored(service)),null]] as const)assert.equal(await resolveTemporalZone(admin(rows,error) as any,f.life.sequence),null);});
test('configuration does not publish a partial multi-zone list when one ignore read fails',async()=>{const assignment={contractVersion:1 as const,integrationId:id(1),organizationId:org,cameraId:id(2),zoneId:f.life.sequence.zoneId,branchId:'37766',terminalId:'8CFE728B0857',enabled:true as const,validFrom:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),capabilities:['pdv_temporal_v1'] as const,consentReference:'synthetic-only',maxGapMs:500};const slots=await loadIntegrationCaptureSlots(admin(null,{code:'missing'}) as any,org,{[id(2)]:[assignment]},{PDV_TEMPORAL_API_ENABLED:'true',PDV_LEGAL_PILOT_ORGANIZATION_ID:org});assert.deepEqual(slots,{});});
test('disjoint service zones do not prove identity or implement subtraction masks',()=>{assert.equal(temporalZonesIntersect(parseTemporalZone(profile,id(71),f.life.zone.polygon),parseTemporalZone(profile,id(72),f.ideal.zone.polygon)),false);});

test('Dreams Foods v5 service polygons remain disjoint from the four published ignore masks',()=>{
 const right=[{x:.43922631919667554,y:.6376122637148293},{x:.5820149469486392,y:.4886579814385383},{x:.6929416430709979,y:.6984527300585522},{x:.541892543336514,y:.8935618939092385}];
 const left=[{x:.25749528734857285,y:.8285255571784433},{x:.44276653382218717,y:.6481019780970848},{x:.52655159888746,y:.9292270611013781},{x:.34718073893337204,y:.9900676042742514}];
 const ignore=[
  [{x:0,y:0},{x:1,y:0},{x:1,y:.445},{x:0,y:.445}],
  [{x:0,y:.445},{x:.235,y:.445},{x:.235,y:1},{x:0,y:1}],
  [{x:.745,y:.445},{x:1,y:.445},{x:1,y:1},{x:.745,y:1}],
  [{x:.235,y:.445},{x:.515,y:.445},{x:.408,y:.625},{x:.235,y:.71}]
 ];
 const services=[parseTemporalZone(profile,id(91),right),parseTemporalZone(profile,id(92),left)];
 assert.equal(temporalZonesIntersect(services[0]!,services[1]!),false);
 for(const [index,mask] of ignore.entries()){
  const excluded=parseTemporalZone(profile,id(93+index),mask);
  for(const service of services) assert.equal(temporalZonesIntersect(service,excluded),false,
   'published ignore '+index+' must not intersect either service');
 }
 // This validates static geometry only, not product continuity, tracking or checkout.
});
