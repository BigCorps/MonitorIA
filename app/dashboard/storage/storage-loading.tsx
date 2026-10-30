import styles from "./storage.module.css";

export function StorageLoading() {
  return (
    <div className={styles.loading} role="status" aria-live="polite">
      <span className={styles.spinner} aria-hidden="true" />
      <div>
        <strong>Calculando os dados armazenados…</strong>
        <p>Estamos consultando o histórico, as imagens e os vídeos. Isso pode levar alguns instantes.</p>
      </div>
    </div>
  );
}
