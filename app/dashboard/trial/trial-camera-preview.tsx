"use client";

import { useState } from "react";
import styles from "./trial.module.css";

type TrialCameraPreviewProps = {
  cameraName: string;
  assetId: string | null;
  capturedAt: string | null;
};

function captureDateLabel(value: string | null) {
  if (!value) return null;
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return null;
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(timestamp);
}

export function TrialCameraPreview({
  cameraName,
  assetId,
  capturedAt,
}: TrialCameraPreviewProps) {
  const [failedAssetId, setFailedAssetId] = useState<string | null>(null);
  const available = Boolean(assetId && failedAssetId !== assetId);
  const capturedLabel = available ? captureDateLabel(capturedAt) : null;

  return (
    <span className={styles.trialCameraPreview}>
      <span className={styles.trialCameraPreviewFrame}>
        {available ? (
          <img
            src={`/api/storage-assets/${assetId}`}
            alt={`Imagem registrada pela câmera ${cameraName}`}
            loading="lazy"
            onError={() => setFailedAssetId(assetId)}
          />
        ) : (
          <span className={styles.trialCameraPreviewFallback}>
            Imagem indisponível
          </span>
        )}
      </span>
      <span className={styles.trialCameraPreviewCaption}>
        {available
          ? capturedLabel
            ? `Imagem de ${capturedLabel} · não ao vivo`
            : "Imagem registrada · não ao vivo"
          : "Conecte a câmera para visualizar"}
      </span>
    </span>
  );
}
