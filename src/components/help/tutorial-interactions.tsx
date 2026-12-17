"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./tutorial.module.css";

export function CopyButton({ label, value, buttonText = "Copiar" }: {
  label: string;
  value: string;
  buttonText?: string;
}) {
  const [message, setMessage] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(`${label}: copiado.`);
    } catch {
      setMessage("Selecione o texto e copie manualmente.");
    }
  }

  return (
    <div className={styles.copyAction}>
      <button type="button" className={styles.secondaryButton} aria-label={buttonText === "Copiar" ? `Copiar ${label}` : buttonText} onClick={copy}>
        {buttonText}
      </button>
      <span className={styles.actionStatus} role="status">{message}</span>
    </div>
  );
}

export function EnlargeButton({ src, alt, caption, children }: {
  src: string;
  alt: string;
  caption: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);

  return (
    <>
      <a
        className={styles.figureLink}
        href={src}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Ampliar imagem: ${caption}`}
        onClick={(event) => {
          if (!dialog.current?.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          setOpened(true);
          dialog.current.showModal();
        }}
      >
        {children}
        <span>Ampliar imagem <span aria-hidden="true">↗</span></span>
      </a>
      <dialog ref={dialog} className={styles.lightbox} aria-label={caption}>
        <form method="dialog">
          <button type="submit" className={styles.secondaryButton}>Fechar imagem</button>
        </form>
        {/* The zoom view uses the full resolution of the local instructional image. */}
        {opened && <img src={src} alt={alt} />}
      </dialog>
    </>
  );
}

export function StepCompletion({ tutorialPath, stepId }: { tutorialPath: string; stepId: string }) {
  const [completed, setCompleted] = useState(false);
  const [ready, setReady] = useState(false);
  const key = `monitoria:help:${tutorialPath}:${stepId}`;

  useEffect(() => {
    try {
      setCompleted(localStorage.getItem(key) === "1");
    } catch {
      // The checklist remains usable for the current visit when storage is unavailable.
    }
    setReady(true);
  }, [key]);

  return (
    <label className={styles.completion} hidden={!ready}>
      <input type="checkbox" checked={completed} onChange={(event) => {
        const next = event.currentTarget.checked;
        setCompleted(next);
        try {
          if (next) localStorage.setItem(key, "1");
          else localStorage.removeItem(key);
        } catch {
          // The in-memory state still reflects the user's choice.
        }
      }} />
      Etapa concluída
    </label>
  );
}
