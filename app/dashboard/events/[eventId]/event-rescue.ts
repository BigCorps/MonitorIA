import { rescueClip, type RescueRow } from "@/src/pdv-legal/rubi-rescue-media";

type Event = {
  id: string;
  sourceKind: "live_camera" | "local_recording";
  startedAt: string;
  endedAt: string | null;
};

// Rows come from the authorized map for this event only. Never promote
// another camera's context to primary evidence for the event.
export function eventRescue(
  event: Event,
  hasOriginal: boolean,
  rows: readonly RescueRow[] = [],
) {
  if (hasOriginal || event.sourceKind !== "live_camera" || !rows.length) return null;
  const direct = rows[0]!.eventId === event.id;
  const start = Date.parse(event.startedAt);
  const end = event.endedAt ? Date.parse(event.endedAt) : NaN;
  const seen = new Set<string>();
  const clips = [];
  for (const row of rows) {
    if ((row.eventId === event.id) !== direct) return null;
    if (!direct && !(start < end && row.fromMs < end && row.toMs > start)) return null;
    const clip = rescueClip(row);
    if (!clip || seen.has(clip.id)) return null;
    seen.add(clip.id);
    clips.push(clip);
  }
  return { direct, partial: rows.some(row => row.partial), clips };
}

type Clip = NonNullable<ReturnType<typeof rescueClip>> & {
  bounds?: {start:number;end:number};
};
export type EventRescue = { direct:boolean;partial:boolean;clips:Clip[] } | null;

export function selectEventVideo(current:EventRescue,period:Clip|null):EventRescue{
  if (current?.direct || !period?.bounds) return current;
  return {direct:true,partial:false,clips:[period]};
}
