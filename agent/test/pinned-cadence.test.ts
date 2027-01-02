import assert from "node:assert/strict";
import test from "node:test";
import { measuredPinnedDurations, probePinnedCadence } from "../src/v102/pinned-cadence.js";

function fixture() {
  const parts = [{startedAt:0,modifiedAt:4018},{startedAt:4018,modifiedAt:5985}];
  const packets = [60,30].flatMap((count,i) => {
    const start = i ? 3960000 : 0;
    const duration = i ? 1940000 : 3960000;
    return Array.from({length:count},(_,j) => {
      const step = i ? Math.floor(j*10/3) : Math.round(j*10/3);
      // Variable 40–100 ms steps inside both TS, including near the join.
      const pts = start*9/100 + step*1800 + (j===4 ? -1800 : 0);
      return { pts, dts:pts, duration:1800, flags:j ? "___" : "K__",
        tags:{"lavf.concatdec.start_time":String(start),"lavf.concatdec.duration":String(duration)} };
    });
  });
  return {parts, data:{streams:[{time_base:"1/90000",codec_name:"h264"}], packets}};
}

test("uses real PTS spans plus a median last step without changing the input",()=>{
  const {parts,data}=fixture();
  const pristine=structuredClone(data);
  assert.deepEqual(measuredPinnedDurations(data,parts,6400),[4,1.98]);
  assert.deepEqual(data,pristine);
  // Filesystem timestamps and requested end never set the durations.
  assert.deepEqual(measuredPinnedDurations(data,[{startedAt:0,modifiedAt:4000},
    {startedAt:4000,modifiedAt:6000}],6000),[4,1.98]);
});

const bad: Record<string,(p:ReturnType<typeof fixture>)=>void>={
  "wrong codec":x=>{x.data.streams[0]!.codec_name="hevc";},
  "wrong clock":x=>{x.data.streams[0]!.time_base="1/1000";},
  "invalid concat span":x=>{for (const p of x.data.packets.slice(60)) p.tags["lavf.concatdec.duration"]="2100000";},
  "negative last step":x=>{for (const p of x.data.packets.slice(60)) p.tags["lavf.concatdec.duration"]="1910000";},
  "unanchored second TS":x=>{x.data.packets[60]!.flags="___";},
  "corrupt packet":x=>{x.data.packets[3]!.flags="_C_";},
  "presentation reordering":x=>{x.data.packets[3]!.dts++;},
  "missing packet":x=>{x.data.packets.splice(12,1);},
  "missing tail":x=>{x.data.packets.pop();},
  "missing TS":x=>{x.data.packets.length=60;},
  "extra TS":x=>{x.parts.pop();},
  "clock gap":x=>{const p=x.data.packets[49]!;p.dts=p.pts+=9000;},
  "wrong packet group":x=>{x.data.packets[70]!.tags["lavf.concatdec.start_time"]="0";},
  "inconsistent inferred length":x=>{x.data.packets[59]!.tags["lavf.concatdec.duration"]="4000000";},
  "bad closing":x=>{x.parts[1]!.modifiedAt+=2000;},
  "bad start":x=>{x.parts[0]!.startedAt=NaN;},
  "shifted TS":x=>{x.parts[1]!.startedAt+=190;x.parts[1]!.modifiedAt+=190;},
};
for (const [name,change] of Object.entries(bad)) {
  test("original retry for "+name,()=>{
    const x=fixture(); change(x);
    assert.equal(measuredPinnedDurations(x.data,x.parts,6400),null);
  });
}
test("never extends the source to meet a late deadline",()=>{
  const {parts,data}=fixture();
  assert.equal(measuredPinnedDurations(data,parts,7100),null);
});
test("unavailable packet probe leaves the existing retry intact",async()=>{
  assert.equal(await probePinnedCadence("/nonexistent/ffprobe","missing",fixture().parts,6400),null);
});

test("small positive errors cannot add up past a genuine closing",()=>{
  // 80/80/40 ms between frames. Each 2 s segment appears to last 2.04 s
  // under a median-only rule. A second segment would double the drift.
  const packets = (n:number)=>Array.from({length:30},(_,j)=>{
    const pts = 178200*n+Math.floor(j/3)*18000+(j%3)*7200;
    return {pts,dts:pts,duration:1800,flags:j?"___":"K__",
      tags:{"lavf.concatdec.start_time":String(n*1980000),"lavf.concatdec.duration":"1980000"}};
  });
  const report = {streams:fixture().data.streams,packets:[...packets(0),...packets(1)]};
  const parts=[{startedAt:0,modifiedAt:2000},{startedAt:2000,modifiedAt:4000}];
  assert.equal(measuredPinnedDurations(report,parts,4000),null);
});

for (const [count,other,seek,tail] of [[82,390,396,400],[62,870,873,854]] as const) {
  test(count+" closed TS with mixed packet metadata are measured by their PTS",()=>{
    const data=fixture().data;
    data.packets=[];
    const parts: Array<{startedAt:number;modifiedAt:number}>=[];
    let from=0, cursor=0;
    for (let i=0;i<count;i++){
      const frames=i%2===0 ? 60 : 30;
      const msec=frames*1000/15;
      // Model the observed totals. These are synthetic PTS, not production samples.
      const different=i%2!==0 && i<2*other/30;
      const duration=different ? 900 : 1800;
      const span=msec*1000-(different ? 50000 : 40000);
      const end=from+msec;
      parts.push({startedAt:from,modifiedAt:end+(i===count-1?seek-tail:0)});
      for (let j=0;j<frames;j++){
        const pts=cursor*.09+Math.round(j*10/3)*1800+(j===4?-1800:0);
        data.packets.push({pts,dts:pts,duration,flags:j?"___":"K__",
          tags:{"lavf.concatdec.start_time":String(cursor),"lavf.concatdec.duration":String(span)}});
      }
      from=end;cursor+=span;
    }
    assert.equal(data.packets.filter(p=>p.duration!==1800).length,other);
    assert.deepEqual(measuredPinnedDurations(data,parts,from+seek),
      parts.map((_,i)=>i%2===0?4:2));
  });
}

test("nominal packet duration alone is neither required nor proof of cadence",()=>{
  const {data,parts}=fixture();
  data.packets[8]!.duration=6000;
  data.packets[9]!.duration=0;
  assert.deepEqual(measuredPinnedDurations(data,parts,6400),[4,1.98]);
  data.packets[8]!.pts+=7200;
  data.packets[8]!.dts+=7200;
  assert.equal(measuredPinnedDurations(data,parts,6400),null);
});
