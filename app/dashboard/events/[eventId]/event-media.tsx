"use client";

import { useState } from "react";
import { pdvDisplayAspect, type PdvMediaGeometry } from "@/src/pdv-legal/media-geometry";
import { SpeedControlledVideo } from "@/src/components/video/speed-controlled-video";
import type { EventRescue } from "./event-rescue";
import styles from "./event-detail.module.css";

type ImageAsset = {
  id: string;
  label: string;
  capturedAt: string | null;
};

type ClipAsset = {
  id: string;
  byteSize: number | null;
};

type Props = {
  invoiceSafeTitle: string;
  images: ImageAsset[];
  clip: ClipAsset | null;
  rescue?: EventRescue;
  expectedEvidenceCount: number;
  timezone: string;
  mediaGeometry?: PdvMediaGeometry;
};

function bytesLabel(value: number | null) {
  if (!value) return null;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function durationLabel(value: number | null) {
  if (!value || !Number.isFinite(value)) return null;
  const seconds = Math.max(0, Math.round(value));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes} min ${remainder} s` : `${minutes} min`;
}

const downloadButtonStyle = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: "34px",
  padding: "0 11px",
  marginLeft: "auto",
  color: "#08745f",
  border: "1px solid #bde8dc",
  borderRadius: "8px",
  background: "#edf9f5",
  fontSize: "8px",
  fontWeight: 850,
  textDecoration: "none",
  whiteSpace: "nowrap",
} as const;

export function EventMedia({
  invoiceSafeTitle,
  images,
  clip: original,
  rescue,
  expectedEvidenceCount,
  timezone,
  mediaGeometry,
}: Props) {
  const [tab, setTab] = useState<"images" | "clip">("images");
  const [selected, setSelected] = useState("");
  const [failed, setFailed] = useState("");
  const active = rescue && tab === "clip" && !original
    ? rescue.clips.find(item => item.id === selected) ?? rescue.clips[0]
    : null;
  const bounds = active?.bounds;
  const clip = active ? { id: active.id, byteSize: null } : original;
  const canPlay = Boolean(original || rescue);
  const context = Boolean(active && !rescue?.direct);
  const [clipDurationSeconds, setClipDurationSeconds] = useState<number | null>(
    null,
  );

  const [dimensions, setDimensions] = useState<Record<string, {width: number; height: number}>>({});
  const rememberDimensions = (id: string, width: number, height: number) => {
    if (mediaGeometry) setDimensions(previous => ({...previous, [id]: {width, height}}));
  };
  const ratioFor = (id: string) => {
    const size = dimensions[id];
    return size ? pdvDisplayAspect(mediaGeometry, size.width, size.height) : undefined;
  };
  const clipRatio = clip && !context ? ratioFor(clip.id) : undefined;
  const selectTab = (next: typeof tab) => {
    setTab(next);
    if (next !== tab) {
      setClipDurationSeconds(null);
      setFailed("");
    }
  };

  const frameLabel = (value: string) => {
    const labels: Record<string, string> = {
      start: "Início",
      peak: "Momento principal",
      end: "Fim",
      extra: "Intermediário",
    };
    return labels[value] ?? value;
  };

  const formatCapturedAt = (value: string) =>
    new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "medium",
      timeZone: timezone,
    }).format(new Date(value));

  return (
    <div>
      <div className={styles.mediaTabs}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "images"}
          className={tab === "images" ? styles.mediaTabActive : ""}
          onClick={() => selectTab("images")}
        >
          Imagens ({images.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "clip"}
          className={tab === "clip" ? styles.mediaTabActive : ""}
          onClick={() => selectTab("clip")}
          disabled={!canPlay}
          title={
            original ? "Assistir ao vídeo completo do acontecimento"
              : rescue?.direct ? "Assistir ao vídeo do acontecimento"
              : rescue ? "Assistir ao Caixa no mesmo horário"
              : "Vídeo indisponível para este acontecimento"
          }
        >
          ▶ Assistir vídeo
        </button>

        {clip && !active ? (
          <a
            href={`/api/storage-assets/${clip.id}?download=1`}
            style={downloadButtonStyle}
          >
            ↓ Baixar vídeo
          </a>
        ) : null}
      </div>

      {active && rescue && (context || rescue.clips.length > 1 || rescue.partial || failed === active.id) ? (
        <div className={styles.evidenceNotice}>
          {!rescue.direct ? <p>Caixa · horário coincidente. A imagem não confirma a mesma pessoa ou compra.</p> : null}
          {rescue.clips.length > 1 ? (
            <label>Trecho do Caixa{" "}
              <select value={active.id} onChange={e => {
                setSelected(e.target.value);
                setClipDurationSeconds(null);
                setFailed("");
              }} style={{ maxWidth: "100%", minHeight: 44 }}>
                {rescue.clips.map(item => (
                  <option key={item.id} value={item.id}>{item.interval} · {item.label}</option>
                ))}
              </select>
            </label>
          ) : <p>{active.interval}</p>}
          {rescue.direct && rescue.partial ? <p>O vídeo cobre apenas parte do intervalo.</p> : null}
          {failed === active.id ? <p role="alert">Não foi possível abrir o vídeo. Atualize a página para tentar novamente.</p> : null}
        </div>
      ) : null}
      {tab === "clip" && clip ? (
        <div className={styles.clipPanel}>
          <SpeedControlledVideo
            key={clip.id}
            controls
            preload="metadata"
            playsInline
            onError={active ? () => setFailed(active.id) : undefined}
            style={clipRatio ? {
              aspectRatio: clipRatio, objectFit: "fill",
              width: `min(100%, ${clipRatio * 68}vh, ${clipRatio * 720}px)`,
              height: "auto", maxHeight: "none", marginInline: "auto",
            } : undefined}
            onPlay={bounds ? e => {
              const video = e.currentTarget;
              if (video.currentTime < bounds.start || video.currentTime >= bounds.end)
                video.currentTime = bounds.start;
            } : undefined}
            onTimeUpdate={bounds ? e => {
              const video = e.currentTarget;
              if (video.currentTime >= bounds.end && !video.paused) video.pause();
            } : undefined}
            onLoadedMetadata={(event) => {
              const video = event.currentTarget;
              if (!context) rememberDimensions(clip.id, video.videoWidth, video.videoHeight);
              const duration = video.duration;
              if (bounds && active) {
                if (!Number.isFinite(duration) || duration <= bounds.start) {
                  video.pause();
                  setFailed(active.id);
                  return;
                }
                video.currentTime = bounds.start;
              }
              setClipDurationSeconds(
                bounds ? Math.min(duration, bounds.end) - bounds.start
                  : Number.isFinite(duration) && duration > 0 ? duration : null,
              );
            }}
            poster={
              !context && !mediaGeometry && images[0]
                ? `/api/storage-assets/${images[0].id}`
                : undefined
            }
          >
            <source
              src={active ? active.url : `/api/storage-assets/${clip.id}`}
              type="video/mp4"
              onError={active ? () => setFailed(active.id) : undefined}
            />
            Seu navegador não conseguiu reproduzir este vídeo.
          </SpeedControlledVideo>
          <div className={styles.clipMeta}>
            <strong>{active && (bounds || context || rescue?.partial) ? active.label : "Vídeo do acontecimento"}</strong>
            <span>
              Sem áudio
              {durationLabel(clipDurationSeconds)
                ? ` · ${durationLabel(clipDurationSeconds)}`
                : ""}
              {bytesLabel(clip.byteSize)
                ? ` · ${bytesLabel(clip.byteSize)}`
                : ""}
            </span>
          </div>
        </div>
      ) : images.length ? (
        <>
          {images.length < expectedEvidenceCount ? (
            <div className={styles.evidenceNotice}>
              Algumas imagens previstas para este acontecimento não estão
              disponíveis. Use as imagens existentes e o vídeo, quando
              disponível, como referência.
            </div>
          ) : null}

          <div className={styles.frames}>
            {images.map((asset) => {
              const ratio = ratioFor(asset.id);
              return <figure key={asset.id}>
                <img
                  src={`/api/storage-assets/${asset.id}`}
                  alt={`${invoiceSafeTitle}: ${frameLabel(asset.label)}`}
                  onLoad={event => rememberDimensions(asset.id, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
                  style={ratio ? {aspectRatio: ratio, objectFit: "fill", height: "auto"} : mediaGeometry ? {aspectRatio: "auto", objectFit: "contain", height: "auto"} : undefined}
                />
                <figcaption>
                  <strong>{frameLabel(asset.label)}</strong>
                  <span>
                    {asset.capturedAt
                      ? formatCapturedAt(asset.capturedAt)
                      : "Horário indisponível"}
                  </span>
                </figcaption>
              </figure>;
            })}
          </div>
        </>
      ) : (
        <div className={styles.emptyBlock}>
          Nenhuma imagem disponível para este acontecimento.
        </div>
      )}
    </div>
  );
}
