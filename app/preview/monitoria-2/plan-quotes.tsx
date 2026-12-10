"use client";

import Link from "next/link";
import { useState } from "react";
import { candidateCameraQuantity, quoteCandidateCount, type CandidateCatalog } from "@/src/billing/catalog-v2";
import { formatBrl } from "@/src/billing/pricing";
import styles from "@/src/components/landing/landing.module.css";

export function PlanQuotes({ catalog }: { catalog: CandidateCatalog }) {
  const [quantityInput, setQuantityInput] = useState("1");
  const quantity = candidateCameraQuantity.safeParse(Number(quantityInput));
  return <section className={styles.section} id="planos">
    <div className={styles.container}>
      <div className={styles.sectionHead}>
        <h1 className={styles.h2}>Planos da MonitorIA</h1>
        <p className={styles.lede}>Simulação interna do catálogo em preparação.</p>
        <label htmlFor="candidate-cameras">Quantidade de câmeras</label>{" "}
        <input id="candidate-cameras" type="number" min={1} max={999} required value={quantityInput}
          onChange={(event) => setQuantityInput(event.target.value)} />
        {!quantity.success && <p role="status">Informe de 1 a 999 câmeras.</p>}
      </div>
      <div className={styles.planGrid}>
        {catalog.plans.map((plan) => {
          const quote = quantity.success ? quoteCandidateCount(catalog, plan.code, quantity.data) : null;
          return <article key={plan.code} data-featured={plan.code === "standard"} className={styles.planCard}>
            <h2 className={styles.planName}>{plan.displayName}</h2>
            <p><strong>{quote ? formatBrl(quote.totalCents) : "—"}</strong> por mês</p>
            <dl>
              <dt>Média por câmera</dt><dd>{quote ? formatBrl(quote.totalCents / quote.cameraCount) : "—"}</dd>
              <dt>Desconto efetivo</dt><dd>{quote ? `${((100 * quote.discountCents) / quote.subtotalCents).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "—"}</dd>
              <dt>Economia mensal</dt><dd>{quote ? formatBrl(quote.discountCents) : "—"}</dd>
            </dl>
            <ul className={styles.planSpecs}>
              <li>{plan.localEvidenceDays} dias de evidências com processamento local</li>
              {plan.cloudEvidenceDays && <li>{plan.cloudEvidenceDays} dias de evidências com processamento em nuvem</li>}
              <li>{plan.metadataRetentionDays} dias de dados de acontecimentos</li>
            </ul>
            {quantity.success && <Link className={`${styles.btn} ${styles.btnPrimary}`}
              href={`/onboarding/monitoria-2?plan=${plan.code}&quantidade=${quantity.data}`}>Continuar configuração</Link>}
          </article>;
        })}
      </div>
    </div>
  </section>;
}
