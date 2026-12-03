"use client";

import { useEffect, useState } from "react";
import { tutorialVideos, tutorialVideoId, tutorialVerticalQuery, type TutorialProduct } from "./tutorial-videos";
import styles from "./tutorial-video.module.css";

export function TutorialVideo({ product, compact = false }: { product: TutorialProduct; compact?: boolean }) {
  const video = tutorialVideos[product];
  const [vertical, setVertical] = useState(false);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(tutorialVerticalQuery);
    const sync = () => setVertical(media.matches);
    sync();
    media.addEventListener("change", sync);
    window.addEventListener("orientationchange", sync);
    return () => {
      media.removeEventListener("change", sync);
      window.removeEventListener("orientationchange", sync);
    };
  }, []);
  const videoId = tutorialVideoId(product, vertical);
  function play() {
    setVertical(window.matchMedia(tutorialVerticalQuery).matches);
    setPlaying(true);
  }
  return (
    <section className={`${styles.tutorial} ${compact ? styles.compact : ""}`} aria-label={video.title}>
      <div className={styles.heading}>
        <span>{product === "standard" ? "Apresentação" : "VEJA NA PRÁTICA"}</span>
        <h2>{video.title}</h2>
        <p>{video.description}</p>
      </div>
      <div className={styles.stage}>
        <div className={styles.frame} data-playing={playing} data-vertical={vertical}>
          {playing ? (
            <iframe
              key={videoId}
              src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0&playsinline=1`}
              title={product === "standard" ? "Apresentação da MonitorIA" : "Como instalar a MonitorIA Protect"}
              loading="lazy"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin"
              allowFullScreen
            />
          ) : (
            <button type="button" className={styles.cover} onClick={play} aria-label={"Reproduzir: " + video.title}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/favicon.svg" alt="" width={62} height={62}/>
              <span className={styles.coverText}><strong>{product === "standard" ? "Assista à apresentação" : "Assista ao passo a passo"}</strong><small>{product === "protect" ? "MonitorIA Protect" : "MonitorIA Standard"}</small></span>
              <span className={styles.play} aria-hidden="true"><svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M8 5v14l12-7z"/></svg></span>
            </button>
          )}
        </div>
        <div className={styles.note}>
          <span>O vídeo se adapta automaticamente à orientação da sua tela.</span>
          {playing && <><a href={`https://www.youtube.com/watch?v=${videoId}`} target="_blank" rel="noopener noreferrer">Abrir no YouTube</a><button type="button" onClick={() => setPlaying(false)}>Fechar vídeo</button></>}
        </div>
      </div>
    </section>
  );
}
