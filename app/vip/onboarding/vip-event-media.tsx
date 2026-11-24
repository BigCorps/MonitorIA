"use client";

import { useState } from "react";
import { SpeedControlledVideo } from "@/src/components/video/speed-controlled-video";
import { EventThumbnailImage } from "@/app/dashboard/events/event-thumbnail";
import styles from "./vip-onboarding.module.css";

export function VipEventMedia({ imageId, clipId, title }: {
  imageId: string | null;
  clipId: string | null;
  title: string;
}) {
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className={styles.eventMedia}>
      {playing && clipId ? (
        <>
          <SpeedControlledVideo controls autoPlay playsInline preload="none"
            src={`/api/storage-assets/${clipId}`}
            poster={imageId ? `/api/storage-assets/${imageId}` : undefined}
            aria-label={`Vídeo: ${title}`} onError={() => setFailed(true)} />
          {failed ? <p role="status">O vídeo não está disponível agora.</p> : null}
          <button type="button" onClick={() => { setPlaying(false); setFailed(false); }}>Fechar vídeo</button>
        </>
      ) : (
        <>
          {imageId ? <EventThumbnailImage assetId={imageId} alt={`Imagem: ${title}`} /> : <span className={styles.mediaPlaceholder}>Imagem indisponível</span>}
          {clipId ? <button type="button" className={styles.playVideo}
            aria-label={`Assistir vídeo: ${title}`} onClick={() => setPlaying(true)}>▶ Assistir vídeo</button>
            : <span className={styles.mediaUnavailable}>Vídeo indisponível</span>}
        </>
      )}
    </div>
  );
}
