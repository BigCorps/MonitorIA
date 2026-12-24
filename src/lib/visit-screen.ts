/** Private candidate queue only. No sale assignment, loss decision or caller side effects. */
export type VisitChannel = "tef" | "ecommerce" | "unknown";
export type ScreenBasket = Readonly<{
  key: string; at: number; channel: VisitChannel;
  state: "paid" | "interrupted" | "pending" | "unknown";
  lines: readonly {sku:string; milli: bigint}[];
}>;
export type Cue = Readonly<{
  at: number; kind: "door" | "shelf" | "freezer" | "cooler" | "aisle" | "counter" | "support";
  // Shape proposals are not a count of goods at exit.
  shapes?: number; edge?: boolean; cleared?: boolean;
}>;
export type ScreenSource = Readonly<{
  from: number; to: number; role: "entrance" | "checkout"; cues: readonly Cue[];
}>;
export function reviewPath(channel:VisitChannel) {
  switch(channel) {
    case "tef": return "counter_then_exit";
    case "ecommerce": return "route_then_exit";
    default: return "both";
  }
}

function quantities(b:ScreenBasket) {
  const out = new Map<string,bigint>();
  for(const {sku,milli} of b.lines) {
    if(!sku.trim() || typeof milli!=="bigint" || milli<=0n) throw Error("invalid_screen_line");
    out.set(sku,(out.get(sku)??0n)+milli);
  }
  if(!out.size) throw Error("empty_screen_basket");
  return out;
}
function overlap(left:Map<string,bigint>,right:Map<string,bigint>) {
  let exact=left.size===right.size;
  for(const [k,n] of left) {
    const m=right.get(k);
    if(m===undefined || n>m) return null;
    if(n!==m) exact=false;
  }
  return exact?"same":"expanded";
}

/** One normalized file for one store, one terminal and one day. Repeated attempts
 * can point to the same paid transaction, but none are converted to receipts.
 * A later payment covering a sub-basket is just a reason for joint review. */
export function screenAttempts(input:readonly ScreenBasket[],windowMs:number) {
  if(!Number.isSafeInteger(windowMs)||windowMs<1||windowMs>3600000) throw Error("invalid_screen_window");
  const rows=[...input].sort((a,b)=>a.at-b.at||a.key.localeCompare(b.key));
  const paidBySku=new Map<string,number[]>(),seen=new Set<string>();
  const baskets=rows.map((r,i)=>{
    if(!r.key || seen.has(r.key)||!Number.isSafeInteger(r.at)) throw Error("invalid_screen_transaction");
    seen.add(r.key);
    const items=quantities(r);
    if(r.state==="paid") for(const k of items.keys()) {
      if(!paidBySku.has(k)) paidBySku.set(k,[]);
      paidBySku.get(k)!.push(i);
    }
    return items;
  });
  return rows.flatMap((row,i)=>{
    if(row.state!=="interrupted") return [];
    // Only scan paid baskets containing the rarest required SKU, in time order.
    let candidates:number[]|undefined;
    for(const k of baskets[i].keys()) {
      const ids=paidBySku.get(k)??[];
      if(!candidates||ids.length<candidates.length) candidates=ids;
    }
    const options:{key:string; delayMs:number; relation:"same"|"expanded"}[]=[];
    const ids=candidates??[];
    let lo=0,hi=ids.length;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(rows[ids[mid]].at<=row.at) lo=mid+1; else hi=mid;
    }
    for(let j=lo;j<ids.length;j++) {
      const k=ids[j],delayMs=rows[k].at-row.at;
      if(delayMs>windowMs) break;
      const relation=overlap(baskets[i],baskets[k]);
      if(relation) options.push({key:rows[k].key,delayMs,relation});
      if(options.length===2) break; // ambiguous, never select a closest buyer
    }
    return [{attempt:row.key, kind:options.length===0?"none":options.length===1?"candidate":"ambiguous",
      candidate:options.length===1?options[0]:null}];
  });
}

/** Offline triage points only. Look around the reported transaction time and
 * keep later door movements even when there is no checkout clip. */
export function screenCues(baskets:readonly ScreenBasket[],sources:readonly ScreenSource[],
                           beforeMs:number,afterMs:number) {
  if(![beforeMs,afterMs].every(n=>Number.isSafeInteger(n)&&n>0&&n<=3600000))
    throw Error("invalid_cue_window");
  const cues:Cue[]=[];
  for(const s of sources) {
    if(![s.from,s.to].every(Number.isSafeInteger)||s.from>=s.to||
      !["entrance","checkout"].includes(s.role)) throw Error("invalid_screen_source");
    for(const c of s.cues) {
      if(!Number.isSafeInteger(c.at)||c.at<s.from||c.at>=s.to||
         (c.kind==="counter"||c.kind==="support")!==(s.role==="checkout")||
         (c.shapes!==undefined&&(c.kind!=="counter"||!Number.isSafeInteger(c.shapes)||c.shapes<1)))
        throw Error("invalid_screen_cue");
      cues.push(c);
    }
  }
  cues.sort((a,b)=>a.at-b.at);
  const sorted=[...baskets].sort((a,b)=>a.at-b.at||a.key.localeCompare(b.key));
  if(new Set(sorted.map(b=>b.key)).size!==sorted.length) throw Error("duplicate_transaction");
  const covered=sorted.filter(b=>sources.some(s=>b.at>=s.from&&b.at<s.to));
  // Include app users and even transactions at the edge of the recording in
  // contention. Reaching for something on a counter does not imply TEF.
  const claims=new Map<Cue,number>();
  let left=0,right=0;
  for(const c of cues) {
    if(c.kind!=="counter") continue;
    while(left<sorted.length&&sorted[left].at<c.at-afterMs) left++;
    while(right<sorted.length&&sorted[right].at<=c.at+beforeMs) right++;
    claims.set(c,right-left);
  }
  let start=0;
  return covered.map(b=>{
    const path=reviewPath(b.channel);
    const from=b.at-beforeMs,to=b.at+afterMs;
    while(start<cues.length&&cues[start].at<from) start++;
    const route:Cue[]=[],peaks:Cue[]=[];
    for(let k=start;k<cues.length&&cues[k].at<=to;k++){
      const c=cues[k];
      (c.kind==="counter"?peaks:route).push(c);
    }
    const ambiguous=peaks.length>1||peaks.some(c=>claims.get(c)!==1);
    const counter=path==="counter_then_exit"&&b.state==="paid"&&!ambiguous
      &&peaks.length===1&&peaks[0].edge===false&&peaks[0].cleared===true?peaks[0]:null;
    return {key:b.key,at:b.at,channel:b.channel,state:b.state,path,
      counterCandidate:counter,counterAmbiguous:ambiguous,route,otherView:peaks,
      decision:"review_only" as const};
  });
}

/** Numerical cue only. A clean peak can support a second look; it cannot
 * prove SKU, ownership, payment or exit. Do not declare a fiscal outcome. */
export function screenComparison(basket:ScreenBasket,row:ReturnType<typeof screenCues>[number],
                                 singleUnitSkus:ReadonlySet<string>) {
  if(basket.key!==row.key||basket.at!==row.at||basket.channel!==row.channel)
    throw Error("wrong_candidate");
  if(basket.state!=="paid" || row.state!=="paid") return "unsettled";
  if(row.counterAmbiguous) return "shared_context";
  if(row.path!=="counter_then_exit") return "route_review";
  const shapes=row.counterCandidate?.shapes;
  if(!shapes) return "no_clear_peak";
  if(!basket.lines.length||basket.lines.some(l=>!singleUnitSkus.has(l.sku)||l.milli<=0n||l.milli%1000n!==0n))
    return "unverified_packaging";
  return basket.lines.reduce((n,l)=>n+l.milli,0n)===BigInt(shapes)*1000n
    ? "same_number_only":"different_number_review";
}
