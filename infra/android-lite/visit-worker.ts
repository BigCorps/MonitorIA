/** Private VM integration. No daemon, schedule, network listener or inference
 * admission. Reuse verified reviews first. If media is needed, only a trusted
 * index can select the two exact chains, never a client-supplied path or URL. */
import type {DatabaseSync} from "node:sqlite";
import {dailyVisitWorker} from "../../src/pdv/visit-daily-review";
import {archiveScope,roles,type Lease,type LiteArchive,type Restored} from "./archive";

export {visitLedgerDigest} from "../../src/pdv/visit-daily-review";
export {touchPayDayReader,linvixDayReader} from "../../src/pdv/visit-day-readers";

type Daily=Parameters<ReturnType<typeof dailyVisitWorker>>[0];
type Day=Parameters<Daily["evidence"]>[0];
type Candidates=Parameters<Daily["evidence"]>[1];
type Chain=Readonly<{count:number;firstDigest:string;lastDigest:string}>;
export type ApprovedPair=Readonly<{
  archiveScope:string; assessmentKey:string; pairId:string;
  // Exclusive end. Addresses observed closes only, not a clock attestation.
  fromCloseMs:number; toCloseMs:number; CAIXA:Chain; GERAL:Chain;
}>;
type ReadPair=(pairId:string,stage:(segment:Restored)=>Promise<void>)=>Promise<void>;
export type LiteReview=Omit<Daily,"evidence">&{
  lookup:(assessmentKey:string,pairId:string)=>Promise<ApprovedPair|null>;
  // Stage bytes privately. Only accept() may commit a review. Independently
  // verified civil spans, visit boundaries and fiscal settlement remain mandatory.
  evidence:(day:Day,candidates:Candidates,readPair:ReadPair,checkpoint:()=>Promise<boolean>)=>
    ReturnType<Daily["evidence"]>;
};
function check(value:unknown):asserts value{if(!value)throw Error("lite_pair_pending");}
const hash=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);

export function liteVisitWorker(db:DatabaseSync,archive:LiteArchive,lease:Lease,clock=Date.now){
  const run=dailyVisitWorker(db,clock);
  return (input:LiteReview)=>run({
    reader:input.reader,accept:input.accept,
    async authorize(){
      const a=await input.authorize(),c=a?.config,t=clock();
      if(!a||!c||lease.enabled!==true||t<lease.fromMs||t>=lease.untilMs||archiveScope(lease)!==archive.scope||
         c.organizationId!==lease.organizationId||c.siteId!==lease.siteId||
         c.entrance.agentId!==lease.agentId||c.checkout.agentId!==lease.agentId||
         c.checkout.cameraId!==lease.cameras.CAIXA||c.entrance.cameraId!==lease.cameras.GERAL||
         Date.parse(a.close.localDate+"T00:00:00-03:00")<lease.fromMs)return null;
      return a;
    },
    async evidence(day,candidates,current){
      check(current);
      const {assessmentKey}=day.plan.scope,{fromMs,toMs}=day.day;
      let open=true,busy=false,failed=false;
      const checkpoint=async()=>open&&!failed&&await current()&&open&&!failed;
      const readPair:ReadPair=async(pairId,stage)=>{
        if(!open||busy||failed){failed=true;throw Error("lite_pair_pending");}
        busy=true;
        try{
          check(hash(pairId)&&await checkpoint());
          const p=structuredClone(await input.lookup(assessmentKey,pairId));
          check(p&&p.pairId===pairId&&p.archiveScope===archive.scope&&p.assessmentKey===assessmentKey&&
            Number.isSafeInteger(p.fromCloseMs)&&Number.isSafeInteger(p.toCloseMs)&&
            p.fromCloseMs>=fromMs&&p.fromCloseMs<p.toCloseMs&&p.toCloseMs<=toMs);
          for(const role of roles){
            const chain=p[role];
            check(Number.isSafeInteger(chain.count)&&chain.count>0&&hash(chain.firstDigest)&&hash(chain.lastDigest));
          }
          for(const role of roles){
            check(await checkpoint());
            let checked=clock(),count=0,prev:Restored|undefined;
            const chain=p[role];
            for await(const row of archive.recover(role,p.fromCloseMs,p.toCloseMs)){
              check(open&&!failed&&row.role===role&&row.cameraId===lease.cameras[role]&&++count<=chain.count);
              if(!prev)check((row.continuity==="start"||row.continuity==="next")&&row.digest===chain.firstDigest);
              else check(row.continuity==="next"&&row.epoch===prev.epoch&&row.sequence===prev.sequence+1&&
                row.previous===prev.digest&&row.relativeStartUs===prev.relativeEndUs);
              if(count===chain.count)check(row.digest===chain.lastDigest);
              if(count===1||clock()-checked>=45000||clock()<checked){
                check(await checkpoint());
                checked=clock();
              }
              prev=row;
              // Do not let a consumer mutate the chain or read adjacent
              // segments through the backing ArrayBuffer of a package.
              await stage({...row,body:Buffer.from(new Uint8Array(row.body).buffer)});
              check(open&&!failed);
            }
            check(count===chain.count&&await checkpoint());
          }
        }catch{failed=true;throw Error("lite_pair_pending");}
        finally{busy=false;}
      };
      try{
        const result=await input.evidence(day,candidates,readPair,checkpoint);
        check(!busy&&!failed);
        return result;
      }finally{open=false;}
    },
  });
}
