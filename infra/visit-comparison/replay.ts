/** Local, operator-supplied, single-store clips. No service credentials, upload or publication. */
import {fileURLToPath} from "node:url";
import {spawn,spawnSync} from "node:child_process";
import {lstatSync, readFileSync} from "node:fs";
import {resolve} from "node:path";
import {z} from "zod";
import {measureDoorMotion} from "../../src/lib/visit-door";
import {screenCues,screenAttempts,screenComparison,type ScreenSource,type Cue} from "../../src/lib/visit-screen";
import {parseOniiVisitFile} from "../../src/pdv/onii-visit-file";
import {oniiScreenBaskets,oniiScreenCalendar,oniiRolloverWindow,outsideRolloverContext} from "../../src/pdv/onii-visit-screen";
import {oniiLocalDay} from "../../src/pdv/onii-daily-archive";
import {MAX_CSV_BYTES} from "../../src/pdv/csv-sales-diagnostic";

import {width,height,cadence,regions,wideReader,reviewNeighbors,indexHintTimes,type Hint,type ClipHint} from "./route";

const coordinate=z.number().min(0).max(1);
const zone=z.array(z.object({x:coordinate,y:coordinate})).min(3).max(128);
const version=z.number().int().positive();
const config=z.object({
  scope:z.object({organizationId:z.string(),moduleId:z.string(),terminalId:z.string(),
    branchCode:z.string(),exportStore:z.string(),headers:z.array(z.string()).max(100)}),
  // Explicit local operator selection; no default, production grant or route.
  rubiRolloverReview:z.object({enabled:z.literal(true),primaryDay:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    adjacentDay:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    organizationId:z.string(),moduleId:z.string(),terminalId:z.string(),branchCode:z.string()}).strict().optional(),
  singleUnitSkus:z.array(z.string().min(1).max(80)).max(10000).default([]),
  profiles:z.object({
    entrance:z.object({version,zones:z.object({door:zone,aisle:zone,shelf:zone,freezer:zone,cooler:zone})}),
    checkout:z.object({version,zones:z.object({counter:zone,freezer:zone.optional(),
      approach:zone.optional(),passage:zone.optional()})})
  }),
  clips:z.array(z.object({role:z.enum(["entrance","checkout"]),
    name:z.string().regex(/^[a-zA-Z0-9._-]+\.mp4$/i),
    from:z.string().datetime({offset:true})}).strict()).min(1).max(128)
}).strict();
type Config=z.infer<typeof config>;
type General=Config["profiles"]["entrance"]["zones"];
const step=(i:number)=>Math.round(1000*i/cadence);
const time=(ms:number)=>new Date(ms-10800000).toISOString().slice(11,23);
function file(p:string,limit:number) {
  const stat=lstatSync(p);
  if(!stat.isFile()||!stat.size||stat.size>limit) throw Error("invalid_input");
  return p;
}
async function wide(path:string,from:number,zones:General) {
  const reader=wideReader(zones);
  const proc=spawn("ffmpeg",["-v","error","-nostdin","-xerror","-noautorotate","-threads","1","-protocol_whitelist","file",
    "-f","mov","-i",path,"-map","0:v:0","-an","-sn","-vf",`fps=${cadence},scale=${width}:${height}:flags=area:out_range=full`,
    "-pix_fmt","yuv444p","-threads","1","-f","rawvideo","pipe:1"],
    {timeout:180000,killSignal:"SIGKILL",stdio:["ignore","pipe","ignore"]});
  const ended=new Promise<boolean>(resolve=>{
    proc.once("error",()=>resolve(false));
    proc.once("close",code=>resolve(code===0));
  });
  try {
    for await(const chunk of proc.stdout) reader.push(chunk);
    if(!await ended) throw Error("wide_decode");
  } finally {
    if(proc.exitCode===null && proc.signalCode===null) proc.kill("SIGKILL");
    await ended;
  }
  const visual=reader.collect();
  const count=visual.frames.length,duration=step(count);
  const frame=(i:number)=>visual.frames[i];
  function* frames(){
    for(let i=0;i<count;i++) yield {atMs:step(i),luma:frame(i),width,height,
      detections:[],continuityReset:false};
  }
  const door=measureDoorMotion({zone_type:"entry",polygon:zones.door},duration,frames());
  if(door.state==="hold") throw Error("door_coverage");
  // Preserve separate local maxima even inside a single door window.
  // This can locate rapid successive actions, never infer a direction or identity.
  const cues:Cue[]=[];
  for(const name of ["door","aisle","shelf","cooler","freezer"] as const) {
    const indices=regions(zones[name]);
    if(indices.length<32) throw Error("invalid_polygon");
    let best=0,at=0,last=-Infinity;
    const flush=()=>{
      if(best>0) cues.push({kind:name,at:from+at});
      best=0;
    };
    for(let i=1;i<count;i++){
      const a=frame(i-1),b=frame(i),ms=step(i);
      let changed=0;
      for(const ix of indices) if(Math.abs(a[ix]-b[ix])>24) changed++;
      const ratio=changed/indices.length;
      if(ratio<.08 || (name==="door"&&!door.windows.some(w=>ms>=w.fromMs&&ms<w.toMs))) continue;
      if(ms-last>1000 || ms-at>5000) flush();
      if(ratio>best) {best=ratio;at=ms;}
      last=ms;
    }
    flush();
  }
  const hints=visual.hints.map(h=>({...h,at:from+h.at,start:from+h.start,end:from+h.end}));
  return {source:{role:"entrance",from,to:from+duration,cues} as ScreenSource,hints,summary:null};
}
const shape=z.number().int().nonnegative();
const readings=z.object({
  frames:z.number().int().positive(),fps:z.number().positive(),at:z.number().nonnegative().nullable(),
  peak:z.object({cylindrical:shape.default(0),bottle:shape.default(0),packet:shape.default(0)}).nullable(),
  samples:shape,cleared:z.boolean(),edge:z.boolean(),
  passage:z.object({region:z.enum(["approach","passage","both"]),kind:z.literal("moving_green_detail"),start:z.number().nonnegative(),
    at:z.number().nonnegative(),end:z.number().nonnegative(),samples:shape.min(3),review:z.literal(true)}).nullable(),
  support:z.object({removed:z.literal(true).nullable(),at:z.number().nonnegative().nullable(),samples:shape}).nullable()
});
function top(path:string,from:number,zones:Config["profiles"]["checkout"]["zones"],format=time){
  const p=spawnSync("python3",["-IB",fileURLToPath(new URL("replay_counter.py",import.meta.url)),path],
    {input:JSON.stringify(zones),encoding:"utf8",timeout:240000,maxBuffer:131072});
  if(p.status!==0) throw Error("counter_decode");
  const result=readings.parse(JSON.parse(p.stdout));
  const cues:Cue[]=[];
  if(result.peak&&result.at!==null&&result.samples>=2) {
    const shapes=Object.values(result.peak).reduce((x,y)=>x+y,0);
    if(shapes>0) cues.push({kind:"counter",at:from+Math.round(result.at*1000),shapes,edge:result.edge,cleared:result.cleared});
  }
  const support=result.support;
  if(support?.removed===true&&support.at!==null&&support.samples>=3) {
    cues.push({kind:"support",at:from+Math.round(support.at*1000)});
  }
  const signal=result.passage;
  const hints:Hint[]=signal?[{kind:"overhead_detail",region:signal.region,pattern:signal.kind,samples:signal.samples,
    start:from+Math.round(signal.start*1000),end:from+Math.round(signal.end*1000),
    at:from+Math.round(signal.at*1000)}]:[];
  return {hints,source:{role:"checkout",from,to:from+Math.round(result.frames*1000/result.fps),cues} as ScreenSource,
    summary:{peak:result.peak,samples:result.samples,cleared:result.cleared,edge:result.edge,
      supportMovement:support?.removed&&support.at!==null?format(from+Math.round(support.at*1000)):null,
      at:result.at!==null?format(from+Math.round(result.at*1000)):null}};
}
async function main(){
  const [manifest,root,sales,adjacentSales,...extra]=process.argv.slice(2);
  const cfg=config.parse(JSON.parse(readFileSync(file(manifest,1024*1024),"utf8")));
  const roll=cfg.rubiRolloverReview;
  if(extra.length||Boolean(roll)!==Boolean(adjacentSales)||
    (roll&&(roll.organizationId!==cfg.scope.organizationId||roll.moduleId!==cfg.scope.moduleId||
      roll.terminalId!==cfg.scope.terminalId||roll.branchCode!==cfg.scope.branchCode)))
    throw Error("invalid_rollover_selection");
  const rolloverWindow=roll?oniiRolloverWindow(roll,Date.now()):null;
  const label=(ms:number)=>roll?oniiLocalDay(ms)+" "+time(ms):time(ms);
  if(rolloverWindow&&cfg.clips.some(c=>{
    const at=Date.parse(c.from);return !Number.isSafeInteger(at)||at<rolloverWindow.from||at>=rolloverWindow.to;
  }))throw Error("day_mismatch");
  if(new Set(cfg.clips.map(c=>c.name)).size!==cfg.clips.length) throw Error("duplicate_source");
  const sources:ScreenSource[]=[];
  const counters=[];
  const hints:ClipHint[]=[];
  // Finish all visual extraction before opening the fiscal file. No prices,
  // times of sales, item labels or expected counts enter either extractor.
  for(const clip of cfg.clips) {
    const path=file(resolve(root,clip.name),512*1024*1024),from=Date.parse(clip.from);
    if(!Number.isSafeInteger(from)) throw Error("clock");
    const result=clip.role==="entrance"?await wide(path,from,cfg.profiles.entrance.zones):
      top(path,from,cfg.profiles.checkout.zones,label);
    sources.push(result.source);
    for(const h of result.hints) {
      if(h.at<h.start||h.end<h.at||h.start<result.source.from||h.end>=result.source.to||
         (h.kind==="overhead_detail")!==(clip.role==="checkout")) throw Error("hint_outside_source");
      hints.push({...h,clip:sources.length-1});
    }
    if(result.summary) counters.push({from:label(from),...result.summary});
  }
  hints.sort((a,b)=>a.start-b.start);
  const nearby=reviewNeighbors(hints);
  const pointers=hints.map((h,id)=>({id,kind:h.kind,region:h.region,pattern:h.pattern,start:label(h.start),
    end:label(h.end),at:label(h.at),samples:h.samples,...nearby[id]}));
  const visual={counters,pointers,entrance:sources.filter(s=>s.role==="entrance").map(s=>({
    from:label(s.from),to:label(s.to),doorMotion:s.cues.filter(c=>c.kind==="door").map(c=>label(c.at)),
    zones:[...new Set(s.cues.map(c=>c.kind))]
  }))};
  const data=parseOniiVisitFile(readFileSync(file(sales,MAX_CSV_BYTES)),sales,cfg.scope);
  // No fiscal cells leave the existing parser. One file per civil date;
  // crossing midnight is allowed only with the explicit second report.
  const calendar=roll?oniiScreenCalendar([
    data,parseOniiVisitFile(readFileSync(file(adjacentSales!,MAX_CSV_BYTES)),adjacentSales!,cfg.scope),
  ],cfg.scope,roll,Date.now()):null;
  if(calendar?sources.some(s=>s.from<calendar.window.from||s.to>calendar.window.to):
    sources.some(s=>oniiLocalDay(s.from)!==data.snapshot.localDate||
      oniiLocalDay(s.to-1)!==data.snapshot.localDate)) throw Error("day_mismatch");
  const baskets=calendar?.baskets??oniiScreenBaskets(data);
  const index=new Map(baskets.map(b=>[b.key,b]));
  const later=screenAttempts(baskets,120000);
  const span=120000;
  const rows=screenCues(baskets,sources,span,span);
  const routeIndex=indexHintTimes(hints,baskets.map(b=>b.at),span);
  const unitSkus=new Set(cfg.singleUnitSkus);
  const units=(key:string)=>index.get(key)!.lines.reduce((q,l)=>q+l.milli,0n);
  const successful=calendar?[]:baskets.filter(b=>b.state==="paid");
  const counts=Object.fromEntries(["ecommerce","tef","unknown"].map(ch=>[ch,
    successful.filter(b=>b.channel===ch).length]));
  // Separate civil dates; never sum reports or present the context day as
  // another total of the requested day. All candidates still contend jointly.
  const report=calendar?{primaryDay:calendar.primaryDay,adjacentDay:calendar.adjacentDay,
    days:calendar.summaries,fiscalCompleteness:"not_certified"}:{
    counts,attempts:baskets.length,paid:successful.length,
    paidCents:String(data.snapshot.transactions.reduce((n,t)=>n+BigInt(t.paidCents??0),0n)),
    commercialMilli:String(successful.reduce((s,b)=>s+units(b.key),0n))};
  const edge=(at:number)=>!!calendar&&outsideRolloverContext(calendar.window,at,span);
  console.log(JSON.stringify({mode:"private_partial_review_only",visual,...report,
    sharedPointers:routeIndex.matches.flatMap((n,i)=>n>1?[i]:[]),
    retries:later.map(r=>({time:label(index.get(r.attempt)!.at),kind:edge(index.get(r.attempt)!.at)?"outside_selected_reports":r.kind,
      later:!edge(index.get(r.attempt)!.at)&&r.candidate?label(index.get(r.candidate.key)!.at):null,
      relation:edge(index.get(r.attempt)!.at)?null:r.candidate?.relation})),
    covered:rows.map(r=>({time:label(r.at),channel:r.channel,path:r.path,state:r.state,
      commercialMilli:r.state==="paid"?String(units(r.key)):null,
      zones:[...new Set(r.route.map(c=>c.kind))],
      supportMovement:r.route.filter(c=>c.kind==="support").map(c=>label(c.at)),
      doorAfter:r.route.filter(c=>c.kind==="door"&&c.at>r.at).map(c=>label(c.at)),
      counterShapes:edge(r.at)?null:r.counterCandidate?.shapes??null,counterAmbiguous:r.counterAmbiguous||edge(r.at),
      counterContext:r.otherView.map(c=>({at:label(c.at),edge:c.edge,cleared:c.cleared,shapes:c.shapes})),
      routePointers:routeIndex.forTime(r.at),
      comparison:edge(r.at)?"outside_selected_reports":screenComparison(index.get(r.key)!,r,unitSkus),
      exitUnits:null,decision:r.decision}))},null,2));
}
main().catch((e:unknown)=>{
  // Never log paths, raw validation errors, spreadsheet cells or subprocess output.
  console.error("private_replay_failed",e instanceof Error&&/^[a-z_]{1,48}$/.test(e.message)?e.message:"invalid_input");
  process.exitCode=1;
});
