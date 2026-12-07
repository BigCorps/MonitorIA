"use client";

import Link from "next/link";
import { useState } from "react";
import { candidateCameraQuantity, type CandidatePlanFeatures } from "@/src/billing/catalog-v2";
import styles from "@/src/components/landing/landing.module.css";

export function PlanQuotes({ plans }: { plans: CandidatePlanFeatures[] }) {
  const [quantityInput, setQuantityInput] = useState("1");
  const quantity = candidateCameraQuantity.safeParse(Number(quantityInput));
  return <section className={styles.section} id="planos">
    <div className={styles.container}>
      <div className={styles.sectionHead}>
        <h1 className={styles.h2}>Planos da MonitorIA</h1>
        <p className={styles.lede}>Prévia interna dos recursos. Valores sob consulta.</p>
        <label htmlFor="candidate-cameras">Quantidade de câmeras</label>{" "}
        <input id="candidate-cameras" type="number" min={1} max={999} required value={quantityInput}
          onChange={(event) => setQuantityInput(event.target.value)} />
        {!quantity.success && <p role="status">Informe de 1 a 999 câmeras.</p>}
      </div>
      <div className={styles.planGrid}>
        {plans.map((plan) => {
          return <article key={plan.code} data-featured={plan.code === "standard"} className={styles.planCard}>
            <h2 className={styles.planName}>{plan.displayName}</h2>
            <p>Valores sob consulta</p>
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
