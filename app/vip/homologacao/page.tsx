import { notFound } from "next/navigation";
import { getInferenceLabScope } from "@/src/inference-lab/access";
import { historicalIndex } from "@/src/inference-lab/history";
import { HistoryComparison } from "./history-comparison";
import styles from "./history.module.css";

export const metadata = { title: "Homologação de inteligência", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function HistoricalComparisonPage() {
  const scope = await getInferenceLabScope();
  if (!scope) notFound();
  const events = await historicalIndex(scope.id);
  return (
    <main className={styles.page}>
      <header>
        <p>MonitorIA VIP · {scope.name}</p>
        <h1>Homologação de inteligência</h1>
        <p>Compare a evidência original, a interpretação histórica e o processamento local.</p>
      </header>
      <HistoryComparison organizationId={scope.id} events={events} />
    </main>
  );
}
