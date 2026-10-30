import styles from "./functioning-guarantee.module.css";

/**
 * Condições comerciais exibidas antes da contratação. O atendimento fora do
 * expediente é prioritário para situações críticas, não um SLA de correção imediata.
 */
export function FunctioningGuarantee({ vip = false }: { vip?: boolean }) {
  return (
    <section className={`${styles.landing} ${vip ? styles.vip : ""}`} aria-label="Garantia de funcionamento">
      <div className={styles.inner}>
        <span className={styles.kicker}>COMPROMISSO MONITORIA · GARANTIA DE FUNCIONAMENTO</span>
        <h2>Veja funcionar nas suas câmeras antes de contratar.</h2>
        <p>
          {vip
            ? "No piloto acompanhado, você verifica a MonitorIA no seu próprio Projeto antes de decidir pelo pagamento."
            : "Teste a MonitorIA nas suas câmeras, sem cartão, antes de decidir pelo pagamento."}
        </p>
        <p>
          Se depois disso alguma funcionalidade validada durante o teste deixar
          de funcionar nas mesmas condições, nossa equipe prioriza o diagnóstico
          e a correção, inclusive fora do horário regular de atendimento
          para ocorrências críticas.
        </p>
        <p className={styles.terms}>
          {vip
            ? "Sem fidelidade nos contratos mensais: você decide mês a mês. Contratos anuais seguem a vigência e as condições aceitas na contratação."
            : "Sem fidelidade na assinatura mensal: você decide mês a mês."}
        </p>
      </div>
    </section>
  );
}

/** Reforço curto no momento efetivo de pagar, sem sugerir que o anual é mensal. */
export function PaymentGuarantee({
  billingCycle = "monthly",
}: {
  billingCycle?: "monthly" | "annual";
}) {
  return (
    <aside className={styles.payment} aria-label="Garantia de funcionamento">
      <strong>Garantia de funcionamento</strong>
      <p>
        Se algo deixar de funcionar como no teste, corrigimos com suporte
        prioritário.
        {billingCycle === "annual"
          ? " Na contratação anual, valem as condições e a vigência contratadas."
          : " Sem fidelidade na contratação mensal."}
      </p>
    </aside>
  );
}
