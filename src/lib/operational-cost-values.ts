// Pure calculations shared by the internal panel and regression tests.
// Empty/missing signals remain unavailable; zero is a valid measured value.
export function nonnegativeNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function storageMonthProjection(bytes: number | null, usdPerGbMonth: number | null) {
  if (bytes === null || usdPerGbMonth === null || bytes < 0 || usdPerGbMonth < 0) return null;
  const result = bytes / 1_000_000_000 * usdPerGbMonth;
  return Number.isFinite(result) ? result : null;
}

export function estimatedOperationalCost(aiEstimate: number | null, allocations: readonly (number | null)[]) {
  // Missing amounts must not be silently converted to zero; allocations must be
  // mutually exclusive and refer to the same month and organization.
  if (aiEstimate === null || allocations.length === 0 || allocations.some(value => value === null || value < 0)) return null;
  const total = aiEstimate + allocations.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return Number.isFinite(total) ? total : null;
}

export type FocusChargeGroup = { service: string; billedUsd: number; quantities: {unit:string;value:number;records:number}[]; records: number };
export type FocusReconciliation = {
  start: string; end: string; sourceRecords: number; projectRecords: number; projectBilledUsd: number;
  unassignedRecords: number; unassignedBilledUsd: number; otherProjectRecords: number;
  groups: FocusChargeGroup[];
};

const MONITORIA_VERCEL_PROJECT = "prj_5YEoHm2nwgMhcQZooDGSYm4okdvk";
function numeric(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Import a complete FOCUS array or JSONL export, never the connector's truncated sample. */
export function reconcileVercelFocus(raw: string): FocusReconciliation {
  const body = raw.trim();
  if (!body || body.length > 20_000_000) throw Error("Arquivo vazio ou acima do limite de 20 MB.");
  let rows: unknown[];
  try {
    rows = body.startsWith("[") ? JSON.parse(body) : body.split(/\r?\n/).filter(line => line.trim()).map(line=>JSON.parse(line));
  } catch { throw Error("Use a exportação FOCUS completa em JSON ou JSONL."); }
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 100_000) throw Error("Exportação inválida ou acima de 100 mil registros.");
  let start=Infinity,end=-Infinity,projectRecords=0,unassignedRecords=0,otherProjectRecords=0,projectBilledUsd=0,unassignedBilledUsd=0;
  const groups = new Map<string,{service:string;billedUsd:number;records:number;quantities:Map<string,{unit:string;value:number;records:number}>}>();
  for(const item of rows){
    if(!item || typeof item!=="object" || Array.isArray(item)) throw Error("Registro FOCUS inválido.");
    const row=item as Record<string,unknown>;
    const cost=numeric(row.BilledCost);
    const from=typeof row.ChargePeriodStart==="string"?Date.parse(row.ChargePeriodStart):NaN;
    const to=typeof row.ChargePeriodEnd==="string"?Date.parse(row.ChargePeriodEnd):NaN;
    if(row.BillingCurrency!=="USD" || cost===null || !Number.isFinite(from) || !Number.isFinite(to) || to<=from || typeof row.ServiceName!=="string" || !row.ServiceName.trim()) {
      throw Error("São necessários valores faturados em USD, serviço e período válido em cada registro.");
    }
    start=Math.min(start,from);end=Math.max(end,to);
    const tags=row.Tags && typeof row.Tags==="object" && !Array.isArray(row.Tags)?row.Tags as Record<string,unknown>:null;
    const id=tags?.ProjectId;
    if(typeof id!=="string" || !id) {unassignedRecords++;unassignedBilledUsd+=cost;continue;}
    if(id!==MONITORIA_VERCEL_PROJECT){otherProjectRecords++;continue;}
    projectRecords++;projectBilledUsd+=cost;
    const service=row.ServiceName.trim();
    const group=groups.get(service)??{service,billedUsd:0,records:0,quantities:new Map()};
    group.billedUsd+=cost;group.records++;
    const quantity=numeric(row.ConsumedQuantity);
    const unit=typeof row.ConsumedUnit==="string"?row.ConsumedUnit.trim():"";
    if(quantity!==null && unit){const entry=group.quantities.get(unit)??{unit,value:0,records:0};entry.value+=quantity;entry.records++;group.quantities.set(unit,entry);}
    groups.set(service,group);
  }
  if(!projectRecords) throw Error("Nenhum registro atribuído ao projeto MonitorIA nesta exportação.");
  if(!Number.isFinite(projectBilledUsd)||!Number.isFinite(unassignedBilledUsd)||[...groups.values()].some(g=>!Number.isFinite(g.billedUsd)||[...g.quantities.values()].some(q=>!Number.isFinite(q.value)))) throw Error("Valores faturados fora do intervalo suportado.");
  return {start:new Date(start).toISOString(),end:new Date(end).toISOString(),sourceRecords:rows.length,projectRecords,projectBilledUsd,unassignedRecords,unassignedBilledUsd,otherProjectRecords,
    groups:[...groups.values()].map(group=>({...group,quantities:[...group.quantities.values()]})).sort((a,b)=>b.billedUsd-a.billedUsd||a.service.localeCompare(b.service))};
}
