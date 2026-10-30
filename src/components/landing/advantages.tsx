import { standardAdvantages, type StandardAdvantageIcon } from "@/src/lib/landing-advantages";
import landing from "./landing.module.css";
import styles from "./advantages.module.css";

function AdvantageIcon({ kind }: { kind: StandardAdvantageIcon }) {
  const artwork = {
    assistant: (
      <>
        <path d="M7 4.5h10a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4h-5l-5 3v-3a4 4 0 0 1-4-4v-6a4 4 0 0 1 4-4Z" />
        <path d="M7.5 10h9M7.5 13.5h5" />
      </>
    ),
    evidence: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <circle cx="8.5" cy="9" r="1.5" />
        <path d="m5.5 17 4.2-4.1 2.8 2.6 2.8-3 3.2 4.5" />
      </>
    ),
    alert: (
      <>
        <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4" />
      </>
    ),
    camera: (
      <>
        <rect x="2.5" y="5.5" width="19" height="13" rx="3" />
        <circle cx="12" cy="12" r="4" />
        <path d="M6 5.5 7.5 3.5h9L18 5.5" />
      </>
    ),
    checkout: (
      <>
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <path d="M7.5 7h9M7.5 11h4M7.5 17h9M14 11h2.5" />
      </>
    ),
    dashboard: (
      <>
        <rect x="3" y="3" width="8" height="8" rx="1.5" />
        <rect x="13" y="3" width="8" height="5" rx="1.5" />
        <rect x="3" y="13" width="8" height="8" rx="1.5" />
        <rect x="13" y="10" width="8" height="11" rx="1.5" />
      </>
    ),
    history: (
      <>
        <path d="M3.5 9.5a9 9 0 1 1-.5 4.5M3 4.5v5.5h5.5" />
        <path d="M12 7.5V12l3 2" />
      </>
    ),
    reports: (
      <>
        <path d="M3 20.5h18" />
        <rect x="5" y="11" width="3.5" height="7" rx="1" />
        <rect x="10.25" y="7" width="3.5" height="11" rx="1" />
        <rect x="15.5" y="3.5" width="3.5" height="14.5" rx="1" />
      </>
    ),
  } satisfies Record<StandardAdvantageIcon, React.ReactNode>;

  return (
    <svg
      className={styles.icon}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      {artwork[kind]}
    </svg>
  );
}

/** Benefícios Standard logo abaixo da primeira dobra, antes da demonstração. */
export function StandardAdvantages() {
  return (
    <section className={`${landing.section} ${styles.section}`} aria-labelledby="standard-advantages-title" id="diferenciais">
      <div className={landing.container}>
        <div className={`${landing.sectionHead} ${styles.intro}`}>
          <p className={landing.eyebrow}>
            <span className={landing.eyebrowTime}>—</span>
            <span>Por que escolher a MonitorIA</span>
          </p>
          <h2 className={landing.h2} id="standard-advantages-title">
            8 motivos para suas câmeras fazerem muito mais.
          </h2>
          <p className={landing.lede}>
            Mais do que gravar: encontre informações, acompanhe a operação e receba avisos relevantes.
          </p>
        </div>

        <div className={styles.grid}>
          {standardAdvantages.map((advantage, index) => (
            <article className={styles.card} key={advantage.icon}>
              <div className={styles.iconWrap}>
                <AdvantageIcon kind={advantage.icon} />
              </div>
              <div className={styles.cardCopy}>
                <span className={styles.number} aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                <h3 className={styles.cardTitle}>{advantage.title}</h3>
                <p className={styles.cardDescription}>{advantage.description}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
