import test from 'node:test';import assert from 'node:assert/strict';
import {assessObjectContinuity,type ObjectContinuityInput,type ObjectObservation} from '../src/pdv-legal/object-continuity';

// Real Dreams Foods v5 geometry (two service + four ignore zones). Observations are synthetic.
const LIFE=[{x:.25749528734857285,y:.8285255571784433},{x:.44276653382218717,y:.6481019780970848},{x:.52655159888746,y:.9292270611013781},{x:.34718073893337204,y:.9900676042742514}];
const IDEAL=[{x:.43922631919667554,y:.6376122637148293},{x:.5820149469486392,y:.4886579814385383},{x:.6929416430709979,y:.6984527300585522},{x:.541892543336514,y:.8935618939092385}];
const IGNORE=[[{x:0,y:0},{x:1,y:0},{x:1,y:.445},{x:0,y:.445}],[{x:0,y:.445},{x:.235,y:.445},{x:.235,y:1},{x:0,y:1}],[{x:.745,y:.445},{x:1,y:.445},{x:1,y:1},{x:.745,y:1}],[{x:.235,y:.445},{x:.515,y:.445},{x:.408,y:.625},{x:.235,y:.71}]];
const zones=[{zoneId:'life',type:'service' as const,polygon:LIFE},{zoneId:'ideal',type:'service' as const,polygon:IDEAL},...IGNORE.map((polygon,i)=>({zoneId:'ignore-'+i,type:'ignore' as const,polygon}))];
const sha=(n:number)=>n.toString(16).padStart(64,'0');
const L={x:.39,y:.85},R={x:.57,y:.66}; // inside LIFE / inside IDEAL
const lerp=(a:{x:number;y:number},b:{x:number;y:number},t:number)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
function input(observations:ObjectObservation[],opts:{n?:number;lost?:number[];homologated?:boolean;ptsStep?:number}={}):ObjectContinuityInput{
 const n=opts.n??30,step=opts.ptsStep??83; // ~12 fps, matching the preserved clips
 return {version:1,timelineId:'synthetic-decoder-1',roiVersion:'v5',zones,detector:{name:'synthetic-fixture',homologationReference:opts.homologated===false?null:'synthetic-only:homologation'},
  frames:Array.from({length:n},(_,i)=>({frameId:'f'+i,ptsMs:i*step,sha256:sha(i+1),decoded:!(opts.lost??[]).includes(i)})),observations};
}
/** One object moving from `a` to `b` across frames [from,to]. */
function walk(trackId:string,a:{x:number;y:number},b:{x:number;y:number},from=0,to=29,kind:ObjectObservation['kind']='item',skip:number[]=[]):ObjectObservation[]{
 return Array.from({length:to-from+1},(_,k)=>from+k).filter(i=>!skip.includes(i)).map(i=>({frameId:'f'+i,trackId,kind,...lerp(a,b,(i-from)/(to-from))}));
}

test('continuous, unique, homologated item crossing LIFE -> IDEAL is established with its immutable frame chain',()=>{
 const r=assessObjectContinuity(input(walk('t1',L,R)));
 assert.equal(r.status,'established');assert.equal(r.identityEstablished,true);assert.equal(r.unitsComparable,true);assert.equal(r.establishedUnits,1);
 const t=r.transfers[0]!;assert.equal(t.fromZoneId,'life');assert.equal(t.toZoneId,'ideal');
 assert.ok(t.frames.every((f,i)=>i===0||f.ptsMs>t.frames[i-1]!.ptsMs));assert.ok(t.frames.every(f=>/^[a-f0-9]{64}$/.test(f.sha256)));
 assert.equal(r.audit.roiVersion,'v5');assert.match(r.audit.inputDigest,/^[a-f0-9]{64}$/);
 assert.equal('candidateSaleKey' in r,false,'continuity evidence never carries a fiscal key');
});

test('without a homologated detector the same chain is only a candidate (current production state)',()=>{
 const r=assessObjectContinuity(input(walk('t1',L,R),{homologated:false}));
 assert.equal(r.status,'inconclusive');assert.equal(r.identityEstablished,false);assert.deepEqual(r.reasons,['detector_not_homologated']);
 assert.equal(r.establishedUnits,null);assert.equal(r.transfers.length,1);
});

test('item appearing independently in both zones (different tracks) is never linked by proximity, time or similarity',()=>{
 const obs=[...walk('left-bottle',L,L,0,14),...walk('right-bottle',R,R,15,29)];
 const r=assessObjectContinuity(input(obs));
 assert.equal(r.status,'no_transfer');assert.equal(r.identityEstablished,false);assert.equal(r.transfers.length,0);
});

test('two similar bottles moving together are ambiguous even when the tracker keeps two ids',()=>{
 const r=assessObjectContinuity(input([...walk('a',L,R),...walk('b',{x:L.x+.02,y:L.y},{x:R.x+.02,y:R.y})]));
 assert.equal(r.status,'inconclusive');assert.ok(r.reasons.includes('similar_object_nearby'));assert.equal(r.establishedUnits,null);
});

test('identity switch (track id jumps implausibly) is rejected',()=>{
 const obs=[...walk('t',L,L,0,14),...walk('t',R,R,15,29)];
 const r=assessObjectContinuity(input(obs));
 assert.equal(r.status,'inconclusive');assert.ok(r.reasons.includes('implausible_motion'));
});

test('short occlusion with no competitor is tolerated; long occlusion and occlusion near another object are not',()=>{
 assert.equal(assessObjectContinuity(input(walk('t',L,R,0,29,'item',[13,14,15]))).status,'established');
 const long=assessObjectContinuity(input(walk('t',L,R,0,29,'item',[8,9,10,11,12,13,14,15,16,17,18,19,20])));
 assert.ok(long.reasons.includes('occlusion_too_long'));assert.equal(long.identityEstablished,false);
 const mid=lerp(L,R,.5),competitor=walk('other',mid,mid,13,15);
 const amb=assessObjectContinuity(input([...walk('t',L,R,0,29,'item',[13,14,15]),...competitor]));
 assert.ok(amb.reasons.includes('ambiguous_occlusion'));assert.equal(amb.identityEstablished,false);
});

test('lost or undecoded frames and PTS jumps inside the span break continuity',()=>{
 const lost=assessObjectContinuity(input(walk('t',L,R,0,29,'item',[14]),{lost:[14]}));
 assert.ok(lost.reasons.includes('frame_loss'));assert.equal(lost.identityEstablished,false);assert.equal(lost.audit.gaps.length,1);
 const jump=assessObjectContinuity(input(walk('t',L,R),{ptsStep:400}));
 assert.ok(jump.reasons.includes('frame_loss'));
});

test('bag / merged group can be followed but its unit count stays unknown',()=>{
 const r=assessObjectContinuity(input(walk('bag',L,R,0,29,'container')));
 assert.equal(r.identityEstablished,true);assert.equal(r.unitsComparable,false);assert.equal(r.establishedUnits,null);
 assert.ok(r.reasons.includes('grouped_or_bagged'));
 const merged=assessObjectContinuity(input(walk('blob',L,R).map(o=>({...o,merged:true}))));
 assert.equal(merged.unitsComparable,false);
});

test('observations under ignore masks are not evidence and count as occlusion',()=>{
 // Route the item through the central ignore polygon: those frames are masked.
 const via={x:.30,y:.62},obs=[...walk('t',L,via,0,14),...walk('t',via,R,15,29)];
 const r=assessObjectContinuity(input(obs));
 assert.equal(r.identityEstablished,false);assert.ok(r.reasons.some(x=>x==='occlusion_too_long'||x==='low_visibility'||x==='implausible_motion'));
});

test('crossing paths of two items at the same instant are ambiguous (no assignment by guess)',()=>{
 const r=assessObjectContinuity(input([...walk('a',L,R),...walk('b',R,L)]));
 assert.equal(r.identityEstablished,false);assert.ok(r.reasons.includes('similar_object_nearby'));
});

test('simultaneous independent sales: two items crossing in opposite directions at different moments are counted separately',()=>{
 const L2={x:.33,y:.93},R2={x:.62,y:.62};
 const r=assessObjectContinuity(input([...walk('a',L,R,0,14),...walk('b',R2,L2,15,29)]));
 assert.equal(r.status,'established');assert.equal(r.establishedUnits,2);
 assert.deepEqual(r.transfers.map(t=>t.fromZoneId+'>'+t.toZoneId).sort(),['ideal>life','life>ideal']);
});

test('temporary rest at left then return right (real case shape) without continuous track stays inconclusive',()=>{
 // Bottles shown at IDEAL, rested at LIFE, later bagged at IDEAL; tracker loses them while hands occlude.
 const obs=[...walk('b',R,R,0,5),...walk('b',L,L,20,25),...walk('bag',R,R,34,39,'container')];
 const r=assessObjectContinuity(input(obs,{n:40}));
 assert.equal(r.identityEstablished,false);assert.equal(r.establishedUnits,null);
 assert.ok(r.reasons.includes('occlusion_too_long')||r.reasons.includes('implausible_motion'));
});

test('final removal (track leaves the frame after zone B) creates no additional transfer or sale',()=>{
 const out={x:.6,y:.98},obs=[...walk('t',L,R,0,19),...walk('t',R,out,20,29)];
 const r=assessObjectContinuity(input(obs));
 assert.equal(r.transfers.length,1);assert.equal(r.establishedUnits,1);
});

test('a blob flickering over the near-shared LIFE/IDEAL border is not a transfer and is never double counted',()=>{
 const edgeL={x:.441,y:.652},edgeR={x:.447,y:.642}; // either side of the v5 boundary, 1 cm apart
 const obs=Array.from({length:30},(_,i)=>({frameId:'f'+i,trackId:'hand',kind:'unknown' as const,...(i%2?edgeR:edgeL)}));
 const r=assessObjectContinuity(input(obs));
 assert.equal(r.status,'no_transfer');assert.equal(r.transfers.length,0);
 const back=assessObjectContinuity(input([...walk('t',L,R,0,9),...walk('t',R,L,10,19),...walk('t',L,R,20,29)]));
 assert.equal(back.transfers.length,3,'each real stable crossing is one transfer, flicker adds none');
});

test('invalid timelines fail closed',()=>{
 const base=input(walk('t',L,R));
 for(const bad of [
  {...base,frames:base.frames.map((f,i)=>i===5?{...f,ptsMs:0}:f)},
  {...base,frames:base.frames.map((f,i)=>i===5?{...f,frameId:'f4'}:f)},
  {...base,frames:base.frames.map((f,i)=>i===5?{...f,sha256:'nothex'}:f)},
  {...base,observations:[...base.observations,{frameId:'missing',trackId:'t',x:.5,y:.5,kind:'item' as const}]},
  {...base,zones:zones.filter(z=>z.zoneId!=='ideal')},
 ]){const r=assessObjectContinuity(bad as ObjectContinuityInput);assert.deepEqual(r.reasons,['invalid_timeline']);assert.equal(r.identityEstablished,false);}
});

test('digest is deterministic for identical evidence',()=>{
 const a=assessObjectContinuity(input(walk('t',L,R))),b=assessObjectContinuity(input(walk('t',L,R)));
 assert.equal(a.audit.inputDigest,b.audit.inputDigest);
});
