"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./events.module.css";
import {pdvDisplayAspect,type PdvMediaGeometry} from "@/src/pdv-legal/media-geometry";

const RETRY_DELAYS_MS = [350, 1500] as const;

type Props = {
  assetId: string;
  alt?: string;
  mediaGeometry?: PdvMediaGeometry;
  fallbackClassName?: string;
  unavailableFallback?: ReactNode;
};

export function EventThumbnailImage({ assetId, alt = "", mediaGeometry, unavailableFallback, fallbackClassName=styles.fallbackLogo }: Props) {
  const [ratio,setRatio]=useState<number|undefined>();
  const [attempt, setAttempt] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setAttempt(0);
    setUnavailable(false);
    setRatio(undefined);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [assetId]);

  if (unavailable) {
    if (unavailableFallback) return unavailableFallback;
    return (
      <img
        className={fallbackClassName}
        src="/favicon.svg"
        alt=""
        title="Imagem temporariamente indisponível"
      />
    );
  }

  const suffix = attempt > 0 ? `?retry=${attempt}` : "";

  return (
    <img
      key={`${assetId}-${attempt}`}
      src={`/api/storage-assets/${assetId}${suffix}`}
      alt={alt}
      loading="lazy"
      decoding="async"
      onLoad={event=>setRatio(pdvDisplayAspect(mediaGeometry,event.currentTarget.naturalWidth,event.currentTarget.naturalHeight))}
      style={ratio?{position:"absolute",inset:"auto",left:0,top:"50%",width:"100%",height:"auto",aspectRatio:ratio,objectFit:"fill",transform:"translateY(-50%)"}:undefined}
      onError={() => {
        if (timerRef.current) return;

        const delay = RETRY_DELAYS_MS[attempt];
        if (delay === undefined) {
          setUnavailable(true);
          return;
        }

        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setAttempt((current) => current + 1);
        }, delay);
      }}
    />
  );
}
