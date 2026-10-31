// Runs the production object-continuity evaluator over an offline benchmark JSON and prints
// privacy-safe aggregate metrics only (no coordinates, no pixels).
// usage: node --import tsx scripts/pdv/evaluate-object-continuity.ts OUT.json [startLocalIso]
import {readFileSync} from 'node:fs';
import {assessObjectContinuity,type ObjectContinuityInput} from '../../src/pdv-legal/object-continuity';

const [file,start]=process.argv.slice(2);
const doc=JSON.parse(readFileSync(file!,'utf8')) as {input:ObjectContinuityInput;clipSha256:string;zoneActivity:Record<string,number[]>};
const r=assessObjectContinuity(doc.input);
const reasons:Record<string,number>={};for(const t of r.transfers)for(const x of t.reasons)reasons[x]=(reasons[x]??0)+1;
// Display in the clip's own offset (e.g. -03:00); the anchor is an approximation, not a calibrated clock.
const offsetMin=start?(m=>m?(m[1]==='-'?-1:1)*(Number(m[2])*60+Number(m[3])):0)(/([+-])(\d{2}):(\d{2})$/.exec(start)):0;
const local=(ms:number)=>start?new Date(Date.parse(start)+ms+offsetMin*60000).toISOString().slice(11,19)+' (approx)':`${(ms/1000).toFixed(1)}s`;
// Zone activity timeline: seconds where >=2% of the service polygon is foreground.
const activity=Object.fromEntries(Object.entries(doc.zoneActivity).map(([z,v])=>{const secs=new Set<number>();v.forEach((a,i)=>{if(a>=.02)secs.add(Math.floor(i/12));});return [z,{activeSeconds:secs.size,first:secs.size?local(Math.min(...secs)*1000):null,last:secs.size?local(Math.max(...secs)*1000):null}];}));
console.log(JSON.stringify({clipSha256:doc.clipSha256,status:r.status,identityEstablished:r.identityEstablished,unitsComparable:r.unitsComparable,establishedUnits:r.establishedUnits,
 frames:r.audit.frameCount,gaps:r.audit.gaps.length,detector:r.audit.detector,homologated:!!r.audit.homologationReference,inputDigest:r.audit.inputDigest,
 candidateTransfers:r.transfers.length,establishedIgnoringHomologation:r.transfers.filter(t=>t.reasons.every(x=>x==='detector_not_homologated'||x==='grouped_or_bagged')).length,
 reasonCounts:reasons,transfersTimeline:r.transfers.slice(0,40).map(t=>({at:local(t.firstPtsMs),dir:t.fromZoneId+'>'+t.toZoneId,spanMs:t.lastPtsMs-t.firstPtsMs,visibleRatio:t.visibleRatio,reasons:t.reasons})),
 zoneActivity:activity},null,1));
