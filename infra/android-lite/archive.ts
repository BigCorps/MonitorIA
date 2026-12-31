/** Inference-only, one private SQLite spool per installation. The Agent owns its
 * own timeline and holds. This process never unlinks or releases that media.
 * Local checkpoints record a verifiable copy, never fiscal/civil authority. */
import {createHash} from "node:crypto";
import type {DatabaseSync} from "node:sqlite";
import {inspectRubiSource,rubiSourcePlan,SOURCE_MAX,type SourcePlan,type SourceRequest,type SourceRole}
  from "../../src/pdv-legal/rubi-source-conservation";
import type {ArchivePort} from "./archive-port";
import type {ClosedSegment} from "./journal-reader";

const HOUR=3_600_000, SLOT_MS=300_000;
export const LOCAL_MS=2*HOUR, OUTAGE_MS=2*HOUR, WINDOW_MS=30*HOUR;
export const roles=["CAIXA","GERAL"] as const;
const uuid=/^[0-9a-f]{8}(?:-[a-f0-9]{4}){3}-[0-9a-f]{12}$/;
const sha=(value:Buffer|string)=>createHash("sha256").update(value).digest("hex");
function check(x:unknown):asserts x{if(!x)throw Error("lite_archive_hold");}
export type Lease={
  namespaceId:string; installationId:string; organizationId:string; siteId:string; agentId:string;
  cameras:Record<SourceRole,string>; kbps:[number,number];
  enabled:boolean; fromMs:number; untilMs:number;
};
export function archiveScope(g:Lease){
  const ids=[g.namespaceId,g.installationId,g.organizationId,g.siteId,g.agentId,g.cameras.CAIXA,g.cameras.GERAL];
  check(ids.every(id=>typeof id==="string" && uuid.test(id)) && new Set(ids).size===ids.length);
  check(Array.isArray(g.kbps) && g.kbps.length===2 && g.kbps.every(v=>Number.isSafeInteger(v)&&v>0&&v<=100000));
  check(Number.isSafeInteger(g.fromMs) && g.fromMs>0 && Number.isSafeInteger(g.untilMs) && g.untilMs>g.fromMs);
  return sha(JSON.stringify(["android-lite-origin-v1",...ids,g.fromMs]));
}
export function packageSegments(scope:string,role:SourceRole,segments:ClosedSegment[],lease:Lease,now:number){
  check(lease.enabled===true && scope===archiveScope(lease) && roles.includes(role));
  check(segments.length>0 && segments.length<=32);
  const rows=segments.map(s=>{
    check(s.cameraId===lease.cameras[role] && s.bytes===s.body.length && s.sha256===sha(s.body) &&
      s.observedMs>=lease.fromMs && s.observedMs<=now-10000 && s.independentCivilProof===false &&
      /^[1-9][0-9]{15,19}$/.test(s.mtimeNs) && Math.abs(Number(BigInt(s.mtimeNs)/1000000n)-s.observedMs)<=10000);
    return [s.name,s.bytes,s.mtimeNs,s.sha256] as const;
  });
  const header=Buffer.from(JSON.stringify({v:1,role,segments:rows}));
  const prefix=Buffer.alloc(12);
  prefix.write("RUBISRC1");prefix.writeUInt32BE(header.length,8);
  check(segments.reduce((b,s)=>b+s.bytes,12+header.length)<=SOURCE_MAX);
  const body=Buffer.concat([prefix,header,...segments.map(s=>s.body)]);
  const times=segments.map(s=>Number(BigInt(s.mtimeNs)/1000000n));
  const plan=rubiSourcePlan(scope,{role,sha256:sha(body),byteSize:body.length,
    firstCloseMs:Math.min(...times),lastCloseMs:Math.max(...times)},lease.fromMs,lease.untilMs,now);
  check(plan && inspectRubiSource(plan,body));
  return {plan,body};
}
type Pending=SourceRequest&{id:number;etag:string|null};
type Indexed=Pending&{info:string;infoHash:string};
type Detail=Pick<ClosedSegment,"epoch"|"sequence"|"relativeStartUs"|"relativeEndUs"|"observedMs"|"digest"|"previous"|"continuity">;
export type Restored=Detail&{cameraId:string;role:SourceRole;name:string;bytes:number;mtimeNs:string;
  sha256:string;body:Buffer;independentCivilProof:false};
const columns="id,role,sha256,byteSize,firstCloseMs,lastCloseMs,etag";
export class LiteArchive {
  readonly scope:string;
  constructor(private db:DatabaseSync,private lease:Lease,private r2:ArchivePort,
    private clock:()=>number=Date.now,private writable:()=>boolean=()=>true){
    this.scope=archiveScope(lease);
    this.active();
    db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF;
      CREATE TABLE IF NOT EXISTS owner(id INTEGER PRIMARY KEY CHECK(id=1),scope TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS progress(role TEXT PRIMARY KEY,token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS packs(
        id INTEGER PRIMARY KEY,role TEXT NOT NULL,sha256 TEXT UNIQUE NOT NULL,
        byteSize INTEGER NOT NULL,firstCloseMs INTEGER NOT NULL,lastCloseMs INTEGER NOT NULL,
        info TEXT NOT NULL,infoHash TEXT NOT NULL,etag TEXT,verifiedMs INTEGER,copy BLOB,
        retryAt INTEGER NOT NULL DEFAULT 0,
        CHECK(copy IS NOT NULL OR (etag IS NOT NULL AND verifiedMs IS NOT NULL)));
      CREATE INDEX IF NOT EXISTS time_idx ON packs(role,lastCloseMs);
      CREATE INDEX IF NOT EXISTS waiting_idx ON packs(id) WHERE etag IS NULL;
      CREATE INDEX IF NOT EXISTS local_idx ON packs(lastCloseMs) WHERE copy IS NOT NULL;`);
    db.prepare("INSERT OR IGNORE INTO owner VALUES (1,?)").run(this.scope);
    check(db.prepare("SELECT scope FROM owner WHERE id=1").get()?.scope===this.scope);
  }
  private active(){
    const now=this.clock();
    check(this.lease.enabled===true && archiveScope(this.lease)===this.scope &&
      Number.isSafeInteger(now) && now>=this.lease.fromMs && now<this.lease.untilMs);
    return now;
  }
  cursor(role:SourceRole){
    this.active();
    return (this.db.prepare("SELECT token FROM progress WHERE role=?").get(role)?.token as string|undefined)??null;
  }
  /** Commit bytes AND consumed journal position together. A remote outage
   * does not stop local ingestion until its own budget is exhausted. */
  stage(role:SourceRole,segments:ClosedSegment[],before:string|null){
    const now=this.active();
    const {plan:p,body}=packageSegments(this.scope,role,segments,this.lease,now);
    const after=segments.at(-1)!.cursor;
    check(after && after!==before && p.firstCloseMs>=now-WINDOW_MS && this.writable());
    const details=segments.map(({epoch,sequence,relativeStartUs,relativeEndUs,observedMs,digest,previous,continuity})=>
      ({epoch,sequence,relativeStartUs,relativeEndUs,observedMs,digest,previous,continuity}));
    // Two hours retained + two additional hours while the store is unreachable.
    // A busy channel must not use up the second camera's outage budget.
    const maxBytes=Math.ceil(this.lease.kbps[role==="CAIXA"?0:1]*450000*(LOCAL_MS+OUTAGE_MS)/HOUR*1.20);
    this.db.exec("BEGIN IMMEDIATE");
    try{
      check(this.cursor(role)===before);
      const held=Number(this.db.prepare("SELECT coalesce(sum(byteSize),0) AS n FROM packs WHERE copy IS NOT NULL AND role=?").get(role)!.n);
      check(held+body.length<=maxBytes);
      const info=JSON.stringify(details);
      this.db.prepare("INSERT INTO packs(role,sha256,byteSize,firstCloseMs,lastCloseMs,info,infoHash,copy) VALUES (?,?,?,?,?,?,?,?)")
        .run(role,p.sha256,p.byteSize,p.firstCloseMs,p.lastCloseMs,info,sha(this.scope+p.sha256+info),body);
      this.db.prepare("INSERT INTO progress VALUES (?,?) ON CONFLICT(role) DO UPDATE SET token=excluded.token").run(role,after);
      this.db.exec("COMMIT");
    }catch(e){this.db.exec("ROLLBACK");throw e;}
  }
  private plan(row:Pending):SourcePlan{
    const now=this.active();
    const p=rubiSourcePlan(this.scope,row,this.lease.fromMs,this.lease.untilMs,now);
    check(p && p.lastCloseMs>=now-WINDOW_MS);
    return p;
  }
  async publishOne(){
    const now=this.active();
    const row=this.db.prepare("SELECT "+columns+" FROM packs WHERE etag IS NULL AND lastCloseMs>=? AND retryAt<=? ORDER BY max(retryAt,lastCloseMs),id LIMIT 1").get(now-WINDOW_MS,now) as Pending|undefined;
    if(!row)return false;
    // A rejected or interrupted object must not starve the other camera.
    this.db.prepare("UPDATE packs SET retryAt=? WHERE id=?").run(now+45000,row.id);
    const plan=this.plan(row);
    const bytes=this.db.prepare("SELECT copy FROM packs WHERE id=?").get(row.id)?.copy;
    check(bytes instanceof Uint8Array && inspectRubiSource(plan,bytes));
    const tag=await this.r2.create(plan,Buffer.from(bytes));
    this.active();
    check(tag && inspectRubiSource(plan,await this.r2.get(plan,tag)));
    const verified=this.active();
    check(this.db.prepare("UPDATE packs SET etag=?,verifiedMs=?,retryAt=0 WHERE id=? AND sha256=? AND etag IS NULL")
      .run(tag,verified,row.id,plan.sha256).changes===1);
    return true;
  }
  async trimOne(){
    const now=this.active();
    const row=this.db.prepare("SELECT "+columns+",info,infoHash FROM packs WHERE copy IS NOT NULL AND etag IS NOT NULL AND lastCloseMs BETWEEN ? AND ? AND retryAt<=? ORDER BY max(retryAt,lastCloseMs+?),id LIMIT 1")
      .get(now-WINDOW_MS,now-LOCAL_MS,now,LOCAL_MS) as Indexed|undefined;
    if(!row)return false;
    // A rejected or interrupted object must not starve the other camera.
    this.db.prepare("UPDATE packs SET retryAt=? WHERE id=?").run(now+45000,row.id);
    const plan=this.plan(row);
    // A HEAD alone cannot demonstrate recoverability. Reuse our conditional GET
    // to verify the entire immutable package, including each segment, once.
    check(row.etag && row.infoHash===sha(this.scope+row.sha256+row.info));
    try{
      check(inspectRubiSource(plan,await this.r2.get(plan,row.etag)));
    }catch(error){
      // Only an explicit, scoped NoSuchKey can invalidate the old receipt.
      // A timeout, access problem, 412 or bad hash cannot authorize recreation.
      // Reuse the existing conditional-create queue, never overwrite an object.
      const failure=error as {name?:string;$metadata?:{httpStatusCode?:number}}|null;
      if(failure?.name==="NoSuchKey" && failure.$metadata?.httpStatusCode===404 &&
          this.active()-plan.lastCloseMs<=WINDOW_MS){
        const local=this.db.prepare("SELECT copy FROM packs WHERE id=?").get(row.id)?.copy;
        check(local instanceof Uint8Array && inspectRubiSource(plan,local));
        check(this.db.prepare(`UPDATE packs SET etag=NULL,verifiedMs=NULL,retryAt=?
          WHERE id=? AND sha256=? AND etag=? AND infoHash=? AND copy IS NOT NULL`)
          .run(this.active()+45000,row.id,row.sha256,row.etag,row.infoHash).changes===1);
      }
      throw error;
    }
    const age=this.active()-plan.lastCloseMs;
    check(age>=LOCAL_MS && age<=WINDOW_MS);
    // Only our redundant copy is retired. No filesystem delete or R2 delete.
    check(this.db.prepare("UPDATE packs SET copy=NULL,retryAt=0 WHERE id=? AND sha256=? AND etag=? AND info=? AND infoHash=? AND verifiedMs IS NOT NULL AND copy IS NOT NULL")
      .run(row.id,row.sha256,row.etag,row.info,row.infoHash).changes===1);
    return true;
  }
  expireIndex(){
    const now=this.active();
    this.db.prepare("DELETE FROM packs WHERE lastCloseMs<? AND copy IS NULL AND etag IS NOT NULL").run(now-WINDOW_MS);
  }
  status(){
    const now=this.active();
    const row=this.db.prepare(`SELECT count(*) AS packs,coalesce(sum(etag IS NULL),0) AS pending,
      coalesce(sum(CASE WHEN copy IS NOT NULL THEN byteSize ELSE 0 END),0) AS localBytes,
      min(CASE WHEN etag IS NULL THEN firstCloseMs END) AS oldest FROM packs`).get()!;
    const expired=Number(this.db.prepare("SELECT count(*) AS n FROM packs WHERE copy IS NOT NULL AND lastCloseMs<?").get(now-WINDOW_MS)!.n);
    return {packs:Number(row.packs),expired,pending:Number(row.pending),localBytes:Number(row.localBytes),
      oldestPendingMs:row.oldest===null?0:now-Number(row.oldest),sourceRelease:false as const};
  }
  lastClose(role:SourceRole){
    this.active();
    return Number(this.db.prepare("SELECT max(lastCloseMs) AS last FROM packs WHERE role=?").get(role)?.last??0);
  }
  /** Aggregate the index only. A recorded close in a slot is NOT continuous
   * footage, an independent clock or evidence the object still exists in R2.
   * Never fill time between first/last closes across a recording interruption. */
  coverage(){
    const now=this.active(),end=Math.floor(now/SLOT_MS)*SLOT_MS;
    const from=end-WINDOW_MS;
    const channels=roles.map(role=>{
      const local=new Set<number>(),verified=new Set<number>();
      const rows=this.db.prepare(`SELECT firstCloseMs,lastCloseMs,copy IS NOT NULL AS local,
          etag IS NOT NULL AND verifiedMs IS NOT NULL AS remote
          FROM packs WHERE role=? AND lastCloseMs>=? AND firstCloseMs<?`);
      for(const row of rows.iterate(role,from,end)){
        for(const at of [Number(row.firstCloseMs),Number(row.lastCloseMs)]){
          if(at<Math.max(now-WINDOW_MS,this.lease.fromMs) || at>=end)continue;
          const slot=Math.floor(at/SLOT_MS)*SLOT_MS;
          if(row.remote)verified.add(slot);
          if(row.local && at>=now-LOCAL_MS)local.add(slot);
        }
      }
      // Count missing complete slots only since authorization. Allow the
      // producer to close the newest batch before reporting a backlog.
      const first=Math.ceil(Math.max(now-WINDOW_MS,this.lease.fromMs)/SLOT_MS)*SLOT_MS;
      let expected=0,missing=0,longest=0,run=0;
      for(let slot=first;slot+SLOT_MS<=now-90000;slot+=SLOT_MS){
        expected++;
        if(verified.has(slot)){run=0;continue;}
        missing++;longest=Math.max(longest,++run);
      }
      return {role,verifiedSlots:verified.size,localSlots:local.size,
        expectedMatureSlots:expected,missingMatureSlots:missing,longestMissingSlots:longest};
    });
    return {slotMs:SLOT_MS,endMs:end,channels,independentCivilProof:false as const};
  }
  /** Periodic readback deliberately uses a pack whose local copy is gone.
   * One small sample per camera, never evidence of 30 hours of continuous coverage. */
  async probePair(){
    const now=this.active(), result:number[]=[];
    for(const role of roles){
      const row=this.db.prepare("SELECT lastCloseMs FROM packs WHERE role=? AND copy IS NULL AND etag IS NOT NULL AND lastCloseMs>=? ORDER BY lastCloseMs LIMIT 1")
        .get(role,now-WINDOW_MS+60000);
      if(!row)return null;
      const end=Number(row.lastCloseMs);
      let restored=0;
      for await(const file of this.restore(role,end,end+1)){
        check(file.bytes>0 && file.sha256===sha(file.body));
        restored++;
      }
      check(restored);
      result.push(now-end);
    }
    return {oldestPairAgeMs:Math.min(...result),independentCivilProof:false};
  }
  /** Normal consumers may use checked spool bytes during an outage. This
   * does not create an R2 receipt or advance the upload checkpoint. */
  recover(role:SourceRole,from:number,to:number){
    return this.readPeriod(role,from,to,true);
  }
  /** Remote-only reads for independent restoration probes. */
  restore(role:SourceRole,from:number,to:number){
    return this.readPeriod(role,from,to,false);
  }
  /** Private streaming recovery. The window addresses observed closes, not a
   * statement of complete coverage, matching, or civil time. Enforce both
   * time and camera scope for the lifetime of the read. Never mix in stale local bytes. */
  private async *readPeriod(role:SourceRole,from:number,to:number,useCache:boolean):AsyncGenerator<Restored>{
    const now=this.active();
    check(roles.includes(role) && Number.isSafeInteger(from) && Number.isSafeInteger(to) &&
      from>=Math.max(this.lease.fromMs,now-WINDOW_MS) && from<to && to<=now);
    const rows=this.db.prepare("SELECT "+columns+",info,infoHash FROM packs WHERE role=? AND lastCloseMs>=? AND firstCloseMs<? ORDER BY id")
      .all(role,from,to) as Indexed[];
    let count=0;
    for(const row of rows){
      const plan=this.plan(row);
      check(plan.role===role && row.infoHash===sha(this.scope+row.sha256+row.info));
      // Read at most one BLOB at a time. A bad or concurrently trimmed copy
      // may be recovered only from the exact verified object.
      const copy=useCache && this.active()-plan.lastCloseMs<=LOCAL_MS+OUTAGE_MS
        ? this.db.prepare("SELECT copy FROM packs WHERE id=? AND sha256=?").get(row.id,row.sha256)?.copy
        : null;
      let b:Buffer|null=copy instanceof Uint8Array?Buffer.from(copy):null;
      let inspected=b?inspectRubiSource(plan,b):null;
      if(!inspected){
        check(row.etag);
        b=await this.r2.get(plan,row.etag);
        inspected=inspectRubiSource(plan,b);
      }
      check(b && inspected);
      const details=JSON.parse(row.info) as Detail[];
      check(Array.isArray(details));
      check(details.length===inspected.manifest.segments.length);
      let offset=12+b.readUInt32BE(8),i=0;
      for(const [name,bytes,mtimeNs,sha256] of inspected.manifest.segments){
        const data=b.subarray(offset,offset+bytes),detail=details[i++];
        offset+=bytes;
        check(detail && uuid.test(detail.epoch) &&
          Object.keys(detail).sort().join(",")==="continuity,digest,epoch,observedMs,previous,relativeEndUs,relativeStartUs,sequence" &&
          [detail.sequence,detail.observedMs,detail.relativeStartUs,detail.relativeEndUs].every(v=>Number.isSafeInteger(v)&&v>=0) &&
          detail.relativeEndUs>detail.relativeStartUs && detail.relativeEndUs-detail.relativeStartUs<=60000000 &&
          ["start","next","gap","overlap","restart"].includes(detail.continuity) &&
          Number(name.slice(14,-3))===detail.sequence && /^[a-f0-9]{64}$/.test(detail.previous) && /^[a-f0-9]{64}$/.test(detail.digest));
        const at=Number(BigInt(mtimeNs)/1000000n);
        check(Math.abs(at-detail.observedMs)<=10000);
        if(at<from || at>=to)continue;
        check(at>=this.active()-WINDOW_MS);
        count++;
        yield {...detail,role,cameraId:this.lease.cameras[role],name,bytes,mtimeNs,sha256,
          body:data,independentCivilProof:false};
      }
    }
    check(count>0);
  }
}
