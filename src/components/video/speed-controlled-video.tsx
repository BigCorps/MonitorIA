"use client";

import { useRef, useState, type ComponentProps } from "react";

export const EVENT_VIDEO_SPEEDS = [0.5, 1, 1.5, 2, 3, 4] as const;

type Props = ComponentProps<"video">;

/**
 * Client-side playback speed control for existing MP4 clips.
 * Only changes HTMLVideoElement.playbackRate: it never transcodes a file,
 * changes the server, or alters the timeline/recorded evidence.
 */
export function SpeedControlledVideo({
  children,
  onLoadedMetadata,
  onRateChange,
  ...videoProps
}: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [speed, setSpeed] = useState(1);

  function changeSpeed(nextSpeed: number) {
    const video = videoRef.current;
    if (!video) return;

    try {
      video.playbackRate = nextSpeed;
      // Browsers may clamp rates; show the rate actually applied.
      setSpeed(video.playbackRate);
    } catch {
      // Keep the current value if this browser rejects a speed.
      setSpeed(video.playbackRate);
    }
  }

  return (
    <div>
      <video
        {...videoProps}
        ref={videoRef}
        onLoadedMetadata={(event) => {
          event.currentTarget.playbackRate = speed;
          onLoadedMetadata?.(event);
        }}
        onRateChange={(event) => {
          setSpeed(event.currentTarget.playbackRate);
          onRateChange?.(event);
        }}
      >
        {children}
      </video>
      <div
        role="group"
        aria-label="Velocidade de reprodução do vídeo"
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          alignItems: "center",
          marginTop: 9,
          marginBottom: 8,
          fontSize: 12,
        }}
      >
        <span style={{ fontWeight: 700, marginRight: 3 }}>
          Velocidade
        </span>
        {EVENT_VIDEO_SPEEDS.map((rate) => (
          <button
            key={rate}
            type="button"
            aria-label={`Reproduzir vídeo em ${rate}x`}
            aria-pressed={speed === rate}
            onClick={() => changeSpeed(rate)}
            style={{
              border: "1px solid #a5b7c4",
              borderRadius: 7,
              background: speed === rate ? "#08745f" : "#f3f7fa",
              color: speed === rate ? "#fff" : "#243950",
              padding: "6px 9px",
              fontSize: 12,
              fontWeight: speed === rate ? 800 : 650,
              cursor: "pointer",
            }}
          >
            {rate}x
          </button>
        ))}
      </div>
    </div>
  );
}
