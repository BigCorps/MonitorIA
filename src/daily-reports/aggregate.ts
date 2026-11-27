/**
 * Deterministic daily-report aggregation foundation. Inputs must already be
 * restricted to the requesting organization, entitled cameras/terminals and
 * retention window. This module does NOT grant access or dispatch push.
 */
export type ReportSale = Readonly<{
  branch: string; terminal: string; saleId: string; at: string;
  paid: boolean; reversed: boolean; itemCancellation: boolean;
  amountCents: number | null;
  analysis: "analyzed" | "pending" | "failed" | "unknown" | "not_eligible";
  // Supplied by the existing authoritative PDV review classifier, not inferred here.
  possibleDifference: boolean | null;
}>;
export type ReportDay = Readonly<{ date: string; timezone: string }>;
function localParts(at: string, timezone: string) {
  if (!Number.isFinite(Date.parse(at))) throw new Error("Invalid report timestamp");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", hourCycle:"h23",
  }).formatToParts(new Date(at));
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return { date: [part("year"),part("month"),part("day")].join("-"), hour:Number(part("hour")) };
}
export function reportLocalDay(at: string, timezone: string): string {
  return localParts(at,timezone).date;
}
export function previousReportDay(at: string, timezone: string): string {
  const date = reportLocalDay(at,timezone);
  const utc = new Date(date+"T00:00:00.000Z");
  utc.setUTCDate(utc.getUTCDate()-1);
  return utc.toISOString().slice(0,10);
}
function validateDay(day: ReportDay) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date)) throw new Error("Invalid report date");
  const parsed = new Date(day.date+"T00:00:00.000Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==day.date)
    throw new Error("Invalid report date");
  // Fail closed on an invalid timezone, even when there are no rows.
  localParts(parsed.toISOString(),day.timezone);
}
function totals() {
  return { records:0, completed:0, reversed:0, partialCancellation:0,
    eligible:0, analyzed:0, pending:0, failed:0, unknown:0, notEligible:0,
    possibleDifferences:0, unknownComparison:0, revenueCents:0, missingAmounts:0 };
}
type Totals = ReturnType<typeof totals>;
function count(t: Totals,s: ReportSale) {
  t.records++;
  if(s.reversed)t.reversed++;
  if(s.itemCancellation&&!s.reversed)t.partialCancellation++;
  if(s.paid&&!s.reversed) {
    t.completed++;
    if(s.amountCents===null)t.missingAmounts++;
    else {
      if(!Number.isSafeInteger(s.amountCents)||s.amountCents<0||!Number.isSafeInteger(t.revenueCents+s.amountCents))
        throw new Error("Invalid fiscal amount");
      t.revenueCents+=s.amountCents;
    }
  }
  if(s.analysis==="not_eligible")t.notEligible++;
  else { t.eligible++; t[s.analysis]++; }
  if(s.possibleDifference===true)t.possibleDifferences++;
  if(s.possibleDifference===null)t.unknownComparison++;
}
function present(t: Totals, sourceComplete: boolean) {
  const {revenueCents,...other}=t;
  return {...other, revenueCents:sourceComplete&&t.missingAmounts===0?revenueCents:null,
    withoutAnalysis:t.eligible-t.analyzed,
    // A gap in synchronization or eligibility prevents a definitive percentage.
    analysisCoverage:sourceComplete&&t.eligible>0&&t.unknown===0
      ?t.analyzed/t.eligible:null};
}
export function aggregateReportSales(day: ReportDay, sales: readonly ReportSale[], sourceComplete: boolean) {
  validateDay(day);
  const overall=totals(), hourly=Array.from({length:24},()=>totals());
  const branches=new Map<string,Totals>(), terminals=new Map<string,Totals>();
  const seen=new Map<string,string>();
  for(const sale of sales) {
    const local=localParts(sale.at,day.timezone);
    if(local.date!==day.date)continue;
    if(!sale.branch||!sale.terminal||!sale.saleId)throw new Error("Invalid fiscal identity");
    const key=JSON.stringify([sale.branch,sale.terminal,sale.saleId]);
    const value=JSON.stringify([sale.at,sale.paid,sale.reversed,sale.itemCancellation,sale.amountCents,sale.analysis,sale.possibleDifference]);
    if(seen.has(key)) {
      if(seen.get(key)!==value)throw new Error("Conflicting duplicate fiscal row");
      continue;
    }
    seen.set(key,value);
    const terminal=JSON.stringify([sale.branch,sale.terminal]);
    if(!branches.has(sale.branch))branches.set(sale.branch,totals());
    if(!terminals.has(terminal))terminals.set(terminal,totals());
    count(overall,sale);count(hourly[local.hour]!,sale);
    count(branches.get(sale.branch)!,sale);count(terminals.get(terminal)!,sale);
  }
  return { ...day, sourceComplete, totals:present(overall,sourceComplete),
    hours:hourly.map((t,hour)=>({hour,...present(t,sourceComplete)})),
    branches:[...branches].map(([branch,t])=>({branch,...present(t,sourceComplete)})),
    terminals:[...terminals].map(([key,t])=>{const [branch,terminal]=JSON.parse(key) as [string,string];return {branch,terminal,...present(t,sourceComplete)};}) };
}
/** No event count is a people count. Coverage is provided by the authoritative
 * monitoring-period source; absence of events alone is never proof of coverage. */
export function aggregateReportEvents(day: ReportDay, events: readonly {id:string;at:string}[],
  coveredHours: readonly ("covered"|"partial"|"uncovered"|"unknown")[]) {
  validateDay(day);
  if(coveredHours.length!==24)throw new Error("Expected 24 coverage states");
  const hours=Array.from({length:24},(_,hour)=>({hour,events:0,coverage:coveredHours[hour]!}));
  const seen=new Map<string,string>();
  for(const event of events){
    const local=localParts(event.at,day.timezone);
    if(local.date!==day.date)continue;
    if(!event.id)throw new Error("Invalid event identity");
    if(seen.has(event.id)){if(seen.get(event.id)!==event.at)throw new Error("Conflicting duplicate event");continue;}
    seen.set(event.id,event.at);hours[local.hour]!.events++;
  }
  return {...day,totalEvents:seen.size,hours:hours.map(h=>({...h,
    state:h.events>0?"activity":h.coverage==="covered"?"no_recorded_activity":h.coverage==="uncovered"?"uncovered":"insufficient_coverage"}))};
}
