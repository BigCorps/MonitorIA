import styles from "./landing.module.css";
import demo from "./search-demonstration.module.css";
import vipTheme from "@/app/vip/landing/vip-landing.module.css";

type Experience = "standard" | "vip";

/** Ilustração do fluxo, sem inventar fatos, horários ou fotos de clientes. */
export function SearchDemonstration({ experience }: { experience: Experience }) {
  const vip = experience === "vip";
  return (
    <section className={`${styles.section} ${demo.section} ${vip ? vipTheme.vipSection : ""}`} id="demonstracao">
      <div className={styles.container}>
        <div className={`${styles.sectionHead} ${styles.wipe}`}>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowTime}>—</span>
            <span>Veja como funciona</span>
          </p>
          <h2 className={styles.h2}>
            {vip ? "Da operação inteira à evidência que importa." : "Da pergunta ao acontecimento, sem rebobinar horas."}
          </h2>
          <p className={styles.lede}>
            {vip
              ? "Pergunte sobre os locais e câmeras do Projeto. A MonitorIA consulta o histórico disponível para orientar a investigação."
              : "Pergunte com suas palavras. Confira horários, resumos e evidências dos acontecimentos registrados."}
          </p>
        </div>

        <div className={demo.panel} data-experience={experience}>
          <div className={demo.windowBar}>
            <span className={demo.liveDot} aria-hidden="true" />
            <strong>{vip ? "Pesquisa IA · Projeto VIP" : "Pesquisa IA · MonitorIA"}</strong>
            <span className={demo.windowHint}>Visualização do fluxo</span>
          </div>
          <div className={demo.workspace}>
            <div className={demo.promptBox}>
              <span className={demo.miniLabel}>Sua pergunta</span>
              <p>O que aconteceu depois do fechamento ontem?</p>
              <small>{vip ? "Período · locais · múltiplas câmeras" : "Período · local · câmera"}</small>
            </div>
            <div className={demo.resultBox}>
              <span className={demo.miniLabel}>O que conferir na resposta</span>
              <div className={demo.field}><span>Horário</span><strong>Do acontecimento registrado</strong></div>
              <div className={demo.field}><span>Resumo</span><strong>Do que a análise identificou</strong></div>
              <div className={demo.field}><span>Evidência</span><strong>Imagem e vídeo, quando disponíveis</strong></div>
            </div>
          </div>
          <p className={demo.disclaimer}>
            Visualização explicativa, não uma captura de cliente nem resultado real. A pesquisa depende de acontecimentos capturados após a ativação. Confira as evidências em decisões importantes.
          </p>
        </div>
        <div className={demo.actionRow}>
          <a href={vip ? "#contato" : "/login?criar=1"} className={`${styles.btn} ${styles.btnPrimary} ${vip ? demo.vipButton : ""}`}>
            {vip ? "Solicitar demonstração" : "Testar nas minhas câmeras"}
          </a>
        </div>
      </div>
    </section>
  );
}
