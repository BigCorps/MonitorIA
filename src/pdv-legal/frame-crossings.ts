import type { CrossingSample } from "./visual-crossings";

/**
 * Ponte OFF entre um rastreador visual externo e o motor de contagem. Os IDs
 * são efêmeros por compra; não há reconhecimento do produto, pessoa ou marca.
 * Requer detecções/IDs estáveis providos por um modelo ainda NÃO homologado.
 */
export type DetectionFrame = Readonly<{
  timestamp: string;
  objects: readonly Readonly<{
    trackId: string;
    /** Coordenadas normalizadas [0..1], referidas à imagem inteira. */
    centerX: number;
    centerY: number;
    confidence: number;
    occluded?: boolean;
  }>[];
}>;

export type RegionPoint = Readonly<{ x: number; y: number }>;
export type VisualDirection = "left-to-right" | "right-to-left" | "top-to-bottom" | "bottom-to-top";

export type FrameCrossingSetup = Readonly<{
  frames: readonly DetectionFrame[];
  zone: readonly RegionPoint[];
  direction: VisualDirection;
  startedAt: string;
  endedAt: string;
}>;

function moment(text: string): number {
  return /(?:Z|[+-]\d{2}:\d{2})$/i.test(text) ? Date.parse(text) : NaN;
}
function inPolygon(x: number, y: number, polygon: readonly RegionPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a.y > y) !== (b.y > y) &&
        x < (b.x-a.x) * (y-a.y)/(b.y-a.y) + a.x) inside = !inside;
  }
  return inside;
}
type TrackState = { phase: "new" | "presented" | "bagged" | "returned"; side: "entry" | "exit" | "none"; streak: number };
type CrossingBuild = Readonly<{ samples: readonly CrossingSample[]; detectedTracks: number }>;

export function deriveCrossingsFromFrames(input: FrameCrossingSetup): CrossingBuild {
  const start = moment(input.startedAt), end = moment(input.endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start ||
      end - start > 30 * 60 * 1000 ||
      !Array.isArray(input.frames) || input.frames.length > 12000 ||
      input.zone.length < 3 || input.zone.length > 24 ||
      !["left-to-right", "right-to-left", "top-to-bottom", "bottom-to-top"].includes(input.direction) ||
      input.zone.some(p=>!Number.isFinite(p.x) || !Number.isFinite(p.y) ||
        p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1)) throw new Error("pdv_frame_setup_invalid");
  const xs=input.zone.map(p=>p.x), ys=input.zone.map(p=>p.y);
  const minX=Math.min(...xs), maxX=Math.max(...xs), minY=Math.min(...ys), maxY=Math.max(...ys);
  if (maxX-minX < 0.1 || maxY-minY < 0.1) throw new Error("pdv_frame_zone_too_small");
  const tracks=new Map<string,TrackState>();
  const aliases=new Map<string,string>();
  const samples:CrossingSample[]=[];
  let last = -Infinity;
  let sequence = 0;
  function emit(alias:string, timestamp:string, movement:CrossingSample["movement"], confidence:number) {
    samples.push({ observationId:String(++sequence),trackId:alias,timestamp,movement,confidence });
  }

  for(const frame of input.frames){
    const at=moment(frame.timestamp);
    if(!Number.isFinite(at) || at<=last || at<start || at>end || frame.objects.length>500)
      throw new Error("pdv_frame_time_or_size_invalid");
    last=at;
    const seen=new Set<string>();
    for(const object of frame.objects){
      const {trackId,centerX:x,centerY:y,confidence}=object;
      if(!/^[a-zA-Z0-9_-]{1,80}$/.test(trackId) || seen.has(trackId) ||
         ![x,y,confidence].every(Number.isFinite) || x<0 || x>1 || y<0 || y>1 ||
         confidence<0 || confidence>1)
        throw new Error("pdv_frame_detection_invalid");
      seen.add(trackId);
      if(!inPolygon(x,y,input.zone))continue;
      let alias=aliases.get(trackId);
      if(!alias){alias="object-"+(aliases.size+1);aliases.set(trackId,alias);}
      const state=tracks.get(alias)??{phase:"new",side:"none",streak:0} as TrackState;
      tracks.set(alias,state);
      if(object.occluded || confidence<0.9){
        emit(alias,frame.timestamp,"occluded",confidence);
        continue;
      }
      const horizontal=input.direction==="left-to-right"||input.direction==="right-to-left";
      const progress=horizontal?(x-minX)/(maxX-minX):(y-minY)/(maxY-minY);
      const oriented=(input.direction==="right-to-left"||input.direction==="bottom-to-top")?1-progress:progress;
      const side=oriented<=0.4?"entry":oriented>=0.6?"exit":"none";
      if(side===state.side){if(side!=="none")state.streak++;}else{state.side=side;state.streak=side==="none"?0:1;}
      if(state.streak<2)continue; // nenhum movimento inferido em um único quadro
      if(side==="entry"&&state.phase==="new"){
        state.phase="presented";
        emit(alias,frame.timestamp,"presented",confidence);
      }else if(side==="exit"&&(state.phase==="presented"||state.phase==="new"||state.phase==="returned")){
        // Se não houve "presented", emitir bagged leva o auditor a inconclusivo.
        if(state.phase==="returned")emit(alias,frame.timestamp,"presented",confidence);
        state.phase="bagged";
        emit(alias,frame.timestamp,"bagged",confidence);
      }else if(side==="entry"&&state.phase==="bagged"){
        state.phase="returned";
        emit(alias,frame.timestamp,"returned",confidence);
      }
    }
  }
  return {samples,detectedTracks:aliases.size};
}
