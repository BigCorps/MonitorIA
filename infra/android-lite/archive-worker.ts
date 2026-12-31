import {DatabaseSync} from "node:sqlite";
import {lstatSync,readFileSync,statfsSync,realpathSync} from "node:fs";
import path from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {SOURCE_MAX,type SourceRole} from "../../src/pdv-legal/rubi-source-conservation";
import {LiteArchive,archiveScope,roles,type Lease} from "./archive";
import {readClosedSegments,type ClosedSegment} from "./journal-reader";
import {r2Archive,type R2Settings} from "./archive-port";

export type Configuration=Lease & {r2:R2Settings};
function check(test:unknown):asserts test{if(!test)throw Error("archive_not_ready");}

/** Bounded producer. Never wait on the object store while copying the short
 * Agent buffer. Commit the checkpoint together with the durable local copy. */
export async function collect(archive:LiteArchive,root:string,lease:Lease,role:SourceRole,clock=Date.now,
  read=readClosedSegments,usage?:(bytes:number,files:number)=>void){
  check(archiveScope(lease)===archive.scope && roles.includes(role));
  const cursor=archive.cursor(role);
  let used=16396, full=false;
  const batch:ClosedSegment[]=[];
  try{
  for await (const item of read({root,cameraIds:roles.map(r=>lease.cameras[r]),cameraId:lease.cameras[role],cursor,limit:32,usage})){
    const now=clock();
    if(Math.max(item.observedMs,Number(BigInt(item.mtimeNs)/1000000n))>now-10000)break;
    if(item.bytes+used>SOURCE_MAX || (batch.length && item.epoch!==batch[0].epoch)){
      check(batch.length>0);
      full=true;break;
    }
    batch.push(item);used+=item.bytes;
    if(batch.length===32 || batch.at(-1)!.observedMs-batch[0].observedMs>=60000){full=true;break;}
  }
  }catch(e){
    // A broken next segment must never discard the already verified prefix.
    if(batch.length)archive.stage(role,batch,cursor);
    throw e;
  }
  if(!batch.length || (!full && batch[0].observedMs>clock()-70000))return 0;
  archive.stage(role,batch,cursor);
  return batch.length;
}

function free(dir:string){
  const s=statfsSync(dir,{bigint:true});return s.bavail*s.bsize;
}
function owned(dir:string){
  const s=lstatSync(dir);
  return realpathSync(dir)===dir && s.isDirectory() && s.uid===process.getuid?.() && (s.mode&0o077)===0;
}
export function pathsFor(ns:string,e:NodeJS.ProcessEnv){
  check(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ns));
  const home="/var/lib/monitoria-cloud/"+ns;
  check(e.MONITORIA_LITE_TIMELINE===home+"/state/clip-buffer" && e.MONITORIA_LITE_ARCHIVE===home+"/archive");
  return {timeline:e.MONITORIA_LITE_TIMELINE,archive:e.MONITORIA_LITE_ARCHIVE};
}
function mounted(home:string,dir:string){
  const t=lstatSync(path.join(home,"state","clip-buffer"));
  return t.isDirectory() && t.dev===lstatSync(dir).dev && t.dev!==lstatSync(home).dev;
}
function credential(ns:string){
  const dir=process.env.CREDENTIALS_DIRECTORY;
  check(dir && path.isAbsolute(dir));
  const name=path.join(dir,"archive.json"),stat=lstatSync(name);
  check(stat.isFile() && stat.size<=8192 && stat.nlink===1 && !(stat.mode&0o077));
  const value=JSON.parse(readFileSync(name,"utf8")) as Configuration;
  check(value.namespaceId===ns && value.enabled===true && value.untilMs> Date.now() &&
    value.fromMs<=Date.now() && value.untilMs-Date.now()<=30*86400000);
  return value;
}
export async function runService(ns:string){
  process.umask(0o077);
  check(typeof process.getuid==="function" && process.getuid()!==0);
  const cfg=credential(ns),p=pathsFor(ns,process.env),base=path.dirname(p.archive);
  check(process.env.MONITORIA_LITE_PAIR===roles.map(r=>cfg.cameras[r]).join(",") &&
    process.env.MONITORIA_LITE_RATES===cfg.kbps.join(",") &&
    process.env.MONITORIA_LITE_ORG===cfg.organizationId);
  check(owned(p.archive) && mounted(base,p.archive));
  const scope=archiveScope(cfg),r2=r2Archive(cfg.r2,process.env.MONITORIA_LITE_R2_HOST||"",scope);
  const dbPath=path.join(p.archive,"spool.sqlite");
  for(const suffix of ["","-wal","-shm","-journal"]){
    try{
      const f=lstatSync(dbPath+suffix);
      check(f.isFile() && f.uid===process.getuid?.() && !(f.mode&0o077) && f.nlink===1);
    }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
  }
  const db=new DatabaseSync(dbPath);
  const writable=()=>mounted(base,p.archive) && free("/")>=24n*1024n**3n &&
    free(p.archive)>=22n*1024n**3n+64n*1024n**2n;
  const archive=new LiteArchive(db,cfg,r2,Date.now,writable);
  let running=true;
  const stop=()=>{running=false;};
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
  const live=()=>running && Date.now()<cfg.untilMs;
  const pressure=new Set<SourceRole>();
  const born=Date.now();
  async function producer(role:SourceRole){
    let failed=false;
    while(live()){
      try{
        const got=await collect(archive,p.timeline,cfg,role,Date.now,readClosedSegments,(bytes,files)=>{
          if(bytes>=48*1024*1024 || files>=1536)pressure.add(role);
          else pressure.delete(role);
        });
        if(failed)console.info("LITE_CAPTURE_RESUMED",role);
        failed=false;
        if(!got)await sleep(10000);
      }catch{
        if(!failed)console.error("LITE_CAPTURE_PENDING",role);
        failed=true;
        await sleep(10000);
      }
    }
  }
  async function deliver(operation:"publishOne"|"trimOne"){
    let delay=0;
    while(live()){
      try{
        const changed=await archive[operation]();
        if(!changed){await sleep(10000);continue;}
        if(delay)console.info("LITE_STORAGE_RESUMED",operation);
        delay=0;
      }catch{
        if(!delay)console.error("LITE_STORAGE_PENDING",operation);
        delay=Math.min(60000,delay?delay*2:2000);
        await sleep(delay);
      }
    }
  }
  async function health(){
    let nextProbe=born,nextCoverage=born;
    while(live()){
      archive.expireIndex();
      const status=archive.status();
      console.info("LITE_SPOOL",JSON.stringify(status));
      // Reuse the existing health loop. No extra timer, R2 request or API call.
      if(Date.now()>=nextCoverage){
        const coverage=archive.coverage();
        console.info("LITE_SLOT_SUMMARY",JSON.stringify(coverage));
        nextCoverage=coverage.endMs+coverage.slotMs;
      }
      for(const role of roles){
        if(pressure.has(role))console.error("LITE_JOURNAL_NEAR_CAPACITY",role);
        if(Date.now()-(archive.lastClose(role)||born)>180000)console.error("LITE_CAPTURE_STALE",role);
      }
      if(Date.now()>=nextProbe){
        try{
          const result=await archive.probePair();
          if(result)console.info("LITE_PAIR_READBACK",JSON.stringify(result));
          else if(Date.now()-cfg.fromMs>3*3600000)console.error("LITE_PAIR_READBACK_PENDING");
        }catch{console.error("LITE_PAIR_READBACK_PENDING");}
        nextProbe=Date.now()+3600000;
      }
      if(status.expired || status.oldestPendingMs>=15*60000 || !writable())console.error("LITE_STORAGE_AT_RISK");
      for(let i=0;i<6 && live();i++)await sleep(10000);
    }
  }
  try{
    await Promise.all([...roles.map(producer),deliver("publishOne"),deliver("trimOne"),health()]);
  }finally{ stop();db.close();r2.close(); }
}
