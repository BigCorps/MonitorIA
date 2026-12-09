/**
 * Converte o horário local informado pelo caixa para um instante real.
 * O fuso precisa ter sido confirmado externamente; nunca pressupomos UTC.
 * Horários repetidos ou inexistentes durante mudanças de horário de verão
 * são recusados, evitando associar venda à gravação errada.
 */
const ZONED = /(?:Z|[+-]\d{2}:\d{2})$/i;
const LOCAL = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?$/;
export function instantFromPdvLocal(value:unknown,verifiedTimeZone:string):string|null {
  if(value===null || value===undefined)return null;
  if(typeof value!=="string")throw new Error("pdv_time_invalid");
  if(/^0001-01-01(?:[T ]|$)/.test(value))return null;
  if(!verifiedTimeZone||!Intl.supportedValuesOf("timeZone").includes(verifiedTimeZone))
    throw new Error("pdv_timezone_not_verified");
  if(ZONED.test(value)){
    const instant=Date.parse(value);
    if(!Number.isFinite(instant))throw new Error("pdv_time_invalid");
    return new Date(instant).toISOString();
  }
  const m=LOCAL.exec(value);
  if(!m)throw new Error("pdv_time_invalid");
  const [year,month,day,hour,minute,second]=m.slice(1,7).map(Number);
  if(year<2000||year>2100||hour>23||minute>59||second>59)
    throw new Error("pdv_time_invalid");
  const fraction=m[7]??"";
  const ms=Number((fraction+"000").slice(0,3));
  const naiveUtc=Date.UTC(year,month-1,day,hour,minute,second,ms);
  if(!Number.isFinite(naiveUtc)||
     new Date(naiveUtc).toISOString().slice(0,19)!==
     [String(year).padStart(4,"0"),String(month).padStart(2,"0"),String(day).padStart(2,"0")].join("-")+
     "T"+[hour,minute,second].map(n=>String(n).padStart(2,"0")).join(":"))
    throw new Error("pdv_time_invalid");
  const fmt=new Intl.DateTimeFormat("en-US",{
    timeZone:verifiedTimeZone,hourCycle:"h23",year:"numeric",
    month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",
  });
  function zoneParts(timestamp:number){
    const parts=fmt.formatToParts(timestamp);
    const val=(type:string)=>Number(parts.find(x=>x.type===type)?.value);
    return Date.UTC(val("year"),val("month")-1,val("day"),
      val("hour"),val("minute"),val("second"),0);
  }
  const hits=new Set<number>();
  // DST: testar offsets antes e depois do possível salto sem depender
  // do timezone local do servidor, incluindo transições de hora cheia.
  for(const probe of [naiveUtc-86400_000,naiveUtc,naiveUtc+86400_000]){
    const offset=zoneParts(probe)-Math.floor(probe/1000)*1000;
    const candidate=naiveUtc-offset;
    if(zoneParts(candidate)===naiveUtc-ms)hits.add(candidate);
  }
  if(hits.size!==1)throw new Error("pdv_timezone_ambiguous");
  return new Date([...hits][0]!).toISOString();
}

/** Serialize the instant with the verified provider-local offset, matching the
 * official API contract exercised by the authorized pilot. */
export function pdvWindowInstantWithOffset(value:string,verifiedTimeZone:string):string {
  if(!ZONED.test(value)||!verifiedTimeZone||!Intl.supportedValuesOf("timeZone").includes(verifiedTimeZone))
    throw new Error("pdv_timezone_not_verified");
  const instant=Date.parse(value);
  if(!Number.isFinite(instant))throw new Error("pdv_time_invalid");
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:verifiedTimeZone,timeZoneName:"longOffset"}).formatToParts(instant);
  const zone=parts.find(p=>p.type==="timeZoneName")?.value;
  const offset=zone==="GMT"?"+00:00":zone?.replace(/^GMT/,"");
  if(!offset||!/^[+-]\d{2}:\d{2}$/.test(offset))throw new Error("pdv_time_invalid");
  const minutes=(Number(offset.slice(1,3))*60+Number(offset.slice(4,6)))*(offset[0]==="-"?-1:1);
  return new Date(instant+minutes*60_000).toISOString().replace(/\.\d{3}Z$/,offset);
}
