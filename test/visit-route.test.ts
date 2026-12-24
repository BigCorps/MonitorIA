import test from "node:test";
import assert from "node:assert/strict";
import {width,plane,wideReader,reviewNeighbors,indexHintTimes,type ClipHint} from "../infra/visit-comparison/route";

const band=(l:number,r:number)=>[{x:l,y:0},{x:r,y:0},{x:r,y:1},{x:l,y:1}];
const zones={shelf:band(0,.3),aisle:band(.3,.7),cooler:band(.7,1)};

function routeHints(data:Uint8Array,profile:typeof zones) {
  const reader=wideReader(profile);
  // Split across a color plane just like a pipe read.
  reader.push(data.subarray(0,plane+12));
  reader.push(data.subarray(plane+12));
  return reader.collect().hints;
}

function colour(path:number[],other=false) {
  const data=new Uint8Array(3*plane*path.length).fill(128);
  for(let i=0;i<path.length;i++) {
    if(path[i]<0) continue;
    for(const x of other?[path[i],path[i]+24]:[path[i]]) {
      for(const c of [1,2]) {
        const index=(i*3+c)*plane+width*68+x;
        data.fill(108,index,index+6);
      }
    }
  }
  return routeHints(data,zones);
}

test("moving mark requires repeatable, distinct locations inside the aisle",()=>{
  assert.equal(colour([64,65,66,68])[0]?.kind,"aisle_detail");
  for(const p of [[62,62,67,67],[63,64,-1,65,68],[13,15,17,19],[65,66,99,95],[60,60,60,60]])
    assert.deepEqual(colour(p),[]);
  assert.deepEqual(colour([64,65,66,68],true),[]);
  assert.throws(()=>routeHints(new Uint8Array(1),zones));
});

function shelf(repeat=false,full=false,permanent=false) {
  const data=new Uint8Array(3*plane*50).fill(150);
  for(let i=12;i<(permanent?50:21);i++){
    const base=i*3*plane;
    for(let y=60;y<70;y++) data.fill(repeat?40:40+i,base+y*width+38,base+y*width+48);
    if(full) data.fill(40+i,base,base+plane);
  }
  return routeHints(data,zones);
}
test("local recovery describes the appearance only, without a return or item count",()=>{
  const [hint]=shelf();
  assert.equal(hint.pattern,"scene_restored");
  assert.equal(hint.kind,"shelf");
  assert.ok(!("units" in hint));
  assert.deepEqual(shelf(true),[]);
  assert.deepEqual(shelf(false,true),[]);
  assert.deepEqual(shelf(false,false,true),[]);
});

function hint(kind:ClipHint["kind"],s:number,clip=0):ClipHint {
  return {clip,kind,start:s*1000,end:s*1000+500,at:s*1000+250,samples:5,
    pattern:kind==="cooler"?"scene_restored":"moving_green_detail"};
}
test("cross-view context preserves competitors and never bridges a fixture across clips",()=>{
  const h=[hint("cooler",0),hint("aisle_detail",1,2),hint("aisle_detail",3),hint("overhead_detail",7,1),
    hint("aisle_detail",18)];
  const related=reviewNeighbors(h);
  assert.deepEqual(related[0].nextInAisle,[2]);
  assert.deepEqual(related[3].otherView,[1,2]);
  assert.deepEqual(related[2].otherView,[3]);
  assert.deepEqual(related[4].otherView,[]);
  assert.throws(()=>reviewNeighbors([...h].reverse()));
});
test("timestamps include both boundaries and preserve clip pointers across competing sales",()=>{
  const h=[hint("cooler",0),hint("overhead_detail",2,1),hint("aisle_detail",3)];
  const r=indexHintTimes(h,[2250,1250,4251],1000);
  assert.deepEqual(r.matches,[1,2,1]);
  assert.deepEqual(r.forTime(1250),[0,1]);
  assert.deepEqual(r.forTime(2250),[1,2]);
  assert.deepEqual(r.forTime(4251),[]);
  assert.deepEqual(indexHintTimes(h,[],1000).matches,[0,0,0]);
});
