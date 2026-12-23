import test from "node:test";
import assert from "node:assert/strict";
import { measureDoorMotion, planDoorReview } from "../src/lib/visit-door";

const door={zone_type:"entry",polygon:[{x:.4,y:.3},{x:.6,y:.3},{x:.6,y:.5},{x:.4,y:.5}]} as const;
const person={class:"person",confidence:.85,box:[.45,.1,.55,.45]};
function frame(atMs:number,value=0, detections:typeof person[]=[]) {
  return {width:50,height:50,continuityReset:false,atMs,detections,
    luma:new Uint8Array(2500).fill(value)};
}
function frames() {
  return Array.from({length:30},(_,i)=>frame(500*i));
}

test("a light step or motion alongside the entrance does not create a passage",()=>{
  const a=frames();
  for(const [i,f] of a.entries()) {
    if(i>5) f.luma.fill(75);
    // Movement to the left of the door, even at the same height.
    for(let y=15;y<25;y++) f.luma.fill(i%2?240:10,50*y,50*y+20);
    f.detections=[{...person,box:[.2,.05,.39,.42]}];
  }
  assert.deepEqual(measureDoorMotion(door,15000,a),{
    state:"review_only",windows:[],samples:30,selectedMs:0});
});

test("two local changes select context without detections or retaining the source image",()=>{
  function* inPlace() {
    const f=frame(0);
    for(let i=0;i<30;i++) {
      f.atMs=i*500;
      f.luma.fill(0);
      if(i===8) f.luma.fill(255,50*16+20,50*16+30);
      yield f;
    }
  }
  assert.deepEqual(measureDoorMotion(door,15000,inPlace()),{
    state:"review_only",samples:30,selectedMs:5500,windows:[
      {fromMs:2000,toMs:7500,motion:true,personNearDoor:false,simultaneous:false}]});
});

test("feet at the corridor edge select context, while a torso over the door is insufficient",()=>{
  const a=frames();
  a[0].detections=[{...person,box:[.43,.05,.53,.51]}];
  a[20].detections=[{...person,box:[.43,.1,.53,.7]}];
  const r=measureDoorMotion(door,15000,a);
  assert.equal(r.state,"review_only");
  assert.deepEqual(r.windows,[{fromMs:0,toMs:3000,motion:false,personNearDoor:true,simultaneous:false}]);
});

test("a return and later overlapping detections are review windows only, clipped and deduplicated",()=>{
  const a=frames();
  a[1].detections=[person];
  a[4].detections=[{...person,box:[.44,.2,.56,.7]}];
  a[25].detections=[person];
  a[28].detections=[person,{...person,box:[.48,.05,.60,.46]}];
  const r=measureDoorMotion(door,15000,a);
  assert.equal(r.state,"review_only");
  assert.deepEqual(r.windows,[
    {fromMs:0,toMs:3500,motion:false,personNearDoor:true,simultaneous:false},
    {fromMs:10500,toMs:15000,motion:false,personNearDoor:true,simultaneous:true}]);
  assert.equal(r.selectedMs,8000);
});

test("changed resolution, jumps, resets, unordered or incomplete clocks yield no proposed cuts",()=>{
  for(const replacement of [{atMs:500},{atMs:0},{atMs:3000},{continuityReset:true},
    {width:25,height:100},{luma:new Uint8Array(0)}]){
    const a=frames();
    a[0].detections=[person];
    Object.assign(a[2],replacement);
    assert.equal(measureDoorMotion(door,15000,a).state,"hold");
  }
  assert.equal(measureDoorMotion(door,15000,frames().slice(6)).state,"hold");
  assert.equal(measureDoorMotion(door,15000,frames().slice(0,20)).state,"hold");
  assert.equal(measureDoorMotion(door,15000,[]).state,"hold");
});

test("reject unmeasurable and out-of-frame zones",()=>{
  for(const polygon of [[],[{x:2,y:.4},...door.polygon],door.polygon.map(({x,y})=>({x:x/10,y:y/10}))]){
    assert.equal(measureDoorMotion({...door,polygon},15000,frames()).state,"hold");
  }
});

test("disabled mode does not read the stream",()=>{
  const result=planDoorReview({mode:"off",reason:"disabled"},new Proxy({} as Parameters<typeof planDoorReview>[1],{
    get(){throw Error("unexpected_read");}
  }));
  assert.equal(result.state,"off");
});

test("a detection between changes keeps the earliest pre-roll",()=>{
  const a=frames();
  a[8].luma.fill(100);
  a[9].luma.fill(100);
  a[9].detections=[person];
  const r=measureDoorMotion(door,15000,a);
  assert.equal(r.state,"review_only");
  assert.deepEqual(r.windows,[{fromMs:2000,toMs:8000,motion:true,personNearDoor:true,simultaneous:false}]);
});

test("insufficient cadence is held instead of silently returning no windows",()=>{
  const sparse=Array.from({length:10},(_,i)=>frame(i*1500,255*(i%2)));
  assert.deepEqual(measureDoorMotion(door,15000,sparse),{state:"hold",reason:"insufficient_cadence"});
  assert.equal(measureDoorMotion(door,1000,[frame(0),frame(500,100)]).state,"hold");
  const slow=frames().filter((_,i)=>i%2===0);
  slow[5].luma.fill(100);
  const good=measureDoorMotion(door,15000,slow);
  assert.equal(good.state,"review_only");
  assert.equal(good.windows.length,1);
});
