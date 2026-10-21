import { StorageLoading } from "./storage-loading";

export default function Loading() {
  return (
    <main className="dashboard-shell">
      <section className="dashboard-content" aria-label="Dados armazenados">
        <StorageLoading />
      </section>
    </main>
  );
}
