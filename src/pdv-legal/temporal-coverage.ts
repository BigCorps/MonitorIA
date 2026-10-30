/** Avaliação conservadora de cobertura temporal; não detecta produtos. */
export type TemporalCoverage = Readonly<{
  startedAt:string;
  endedAt:string;
  frameTimes:readonly string[];
  /** Limite validado pelo chamador para o detector e a cena. */
  maxGapMs:number;
}>;
export type TemporalCoverageResult =
  | Readonly<{status:"covered"; frames:number; largestGapMs:number}>
  | Readonly<{status:"inconclusive"; reason:"invalid"|"missing_frames"|"gap"}>;
const instant=(v:string):number => /(?:Z|[+-]\d{2}:\d{2})$/i.test(v) ? Date.parse(v) : NaN;

export function assessTemporalCoverage(input:TemporalCoverage):TemporalCoverageResult {
  const start=instant(input.startedAt),end=instant(input.endedAt);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start || end-start>30*60_000 ||
     !Number.isFinite(input.maxGapMs)||input.maxGapMs<=0||input.maxGapMs>1000 ||
     !Array.isArray(input.frameTimes)||input.frameTimes.length>120000)
    return {status:"inconclusive",reason:"invalid"};
  if(input.frameTimes.length<2)return {status:"inconclusive",reason:"missing_frames"};
  let previous=start,largest=0,first=true;
  for(const value of input.frameTimes){
    const t=instant(value);
    if(!Number.isFinite(t)||t<start||t>end||t<previous || (!first && t===previous))
      return {status:"inconclusive",reason:"invalid"};
    largest=Math.max(largest,t-previous);
    previous=t;
    first=false;
  }
  largest=Math.max(largest,end-previous);
  if(largest>input.maxGapMs)return {status:"inconclusive",reason:"gap"};
  return {status:"covered",frames:input.frameTimes.length,largestGapMs:largest};
}
