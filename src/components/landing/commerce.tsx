import {
  assistantExamples,
  boundaries,
  compatibility,
  primaryCta,
  secondaryCta,
  trialCta,
  trialIsLive,
  trialNote,
  discountTiers,
  faq,
  integration,
  invoiceExample,
  landingPlans,
  planIncludes,
  trialFacts,
} from "@/src/lib/landing-content";
import { CtaLink } from "./cta-link";
import { cardBillingEnabled } from "@/src/lib/billing/infinitepay-card";
import styles from "./landing.module.css";

export function Plans() {
  return (
    <section className={styles.section} id="planos">
      <div className={`${styles.container} ${styles.recede}`}>
        <div className={`${styles.sectionHead} ${styles.wipe}`}>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowTime}>—</span>
            <span>Planos</span>
          </p>
          <h2 className={styles.h2}>Você escolhe câmera a câmera.</h2>
          <p className={styles.lede}>
            Não existe mensalidade por conta, por empresa nem por local. Você paga só pelas
            câmeras ativas e escolhe o plano de cada uma. Uma fatura por empresa.
          </p>
        </div>

        <div className={`${styles.planGrid} ${styles.stagger}`}>
          {landingPlans.map((plan) => (
            <article
              className={styles.planCard}
              key={plan.code}
              data-featured={plan.code === "standard"}
            >
              {/* Antes este selo repetia o nome do plano ("Câmera Atenta" com
                  "Atenta" logo abaixo). Agora carrega o posicionamento. */}
              <span className={styles.planCode}>{plan.badge}</span>
              <h3 className={styles.planName}>{plan.name}</h3>
              <p className={styles.planPrice}>
                <b className={styles.mono}>R$ {plan.price}</b>
                <span>por câmera / mês</span>
              </p>
              <p className={styles.planSummary}>{plan.summary}</p>

              <ul className={styles.planSpecs}>
                <li>
                  {plan.history} de histórico
                  <span>Tudo pesquisável</span>
                </li>
                <li>
                  {plan.images}
                  <span>{plan.imageDetail}</span>
                </li>
                <li>
                  {plan.clip ?? "Sem clipe de vídeo"}
                  {plan.clip ? <span>Guardado à parte das imagens</span> : null}
                </li>
              </ul>
            </article>
          ))}
        </div>

        <div className={`${styles.includes} ${styles.reveal}`}>
          <p className={styles.tableCaption}>Incluído em todos os planos</p>
          <ul className={styles.includesList}>
            {planIncludes.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>

        {/* Desconto e fatura no mesmo bloco: a régua explica a regra, a fatura
            prova a regra. Antes eram dois argumentos soltos em sequência. */}
        <div className={`${styles.discount} ${styles.reveal}`}>
          <div className={styles.tierTable}>
            <p className={styles.tableCaption}>Cada câmera nova entra mais barata</p>
            {discountTiers.map((tier) => (
              <div className={styles.tierRow} key={tier.range}>
                <span>{tier.range}</span>
                <b className={styles.mono}>{tier.off}</b>
              </div>
            ))}
            <p className={styles.scaleNote}>
              O desconto vale para a posição, não para a conta inteira. Cada câmera nova
              entra na faixa seguinte e mantém o preço dela.
            </p>
          </div>

          <div className={styles.invoiceTable}>
            <p className={styles.tableCaption}>Exemplo de fatura · 4 câmeras</p>
            {invoiceExample.lines.map((line, index) => (
              <div className={styles.invoiceRow} key={`${line.label}-${index}`}>
                <span>{line.label}</span>
                <b className={styles.mono}>{line.value}</b>
              </div>
            ))}
            <div className={styles.invoiceRow}>
              <span className={styles.dim}>Subtotal</span>
              <b className={`${styles.mono} ${styles.dim}`}>{invoiceExample.subtotal}</b>
            </div>
            <div className={styles.invoiceRow}>
              <span className={styles.dim}>Desconto</span>
              <b className={`${styles.mono} ${styles.dim}`}>− {invoiceExample.discount}</b>
            </div>
            <div className={`${styles.invoiceRow} ${styles.invoiceTotal}`}>
              <span>Total no mês</span>
              <b className={styles.mono}>{invoiceExample.total}</b>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Assistente.
 *
 * Invertido: antes a seção abria explicando o limite de uso — vendia a
 * fatura, não o produto. Agora a capacidade vem primeiro, a cota mensal
 * desceu para nota de rodapé do cartão da direita, e a integração com
 * ChatGPT e Claude entrou aqui em vez de virar uma seção própria.
 */
export function Assistant() {
  return (
    <section className={`${styles.section} ${styles.sectionDeep}`}>
      <div className={`${styles.container} ${styles.assistant} ${styles.reveal} ${styles.recede}`}>
        <div>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowTime}>—</span>
            <span>Pesquisa IA</span>
          </p>
          <h2 className={styles.h2}>Aconteceu? Pergunte ao MonitorIA.</h2>
          <p className={styles.lede}>
            Quer saber se houve movimento depois do expediente, quando chegou
            uma entrega ou quanto tempo alguém ficou esperando?
          </p>
          <p className={`${styles.lede} ${styles.assistantFollowup}`}>
            Em vez de assistir horas de gravação, faça a pergunta com suas próprias
            palavras. O MonitorIA pesquisa os acontecimentos disponíveis e mostra
            horários, resumos e evidências para você conferir.
          </p>

          <div className={styles.includes}>
            <p className={styles.tableCaption}>Perguntas que você pode fazer</p>
            <ul className={styles.includesList}>
              {assistantExamples.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </div>

        <div>
          <div className={styles.quotaCard}>
            <p className={styles.tableCaption}>Suas câmeras agora têm respostas</p>
            <h3 className={styles.assistantValueHeadline}>Encontre o momento certo.</h3>
            <p className={styles.quotaCaption}>
              Suas câmeras registram o que acontece. O MonitorIA ajuda você a
              encontrar a informação que precisa, sem perder tempo procurando
              manualmente nas gravações.
            </p>
          </div>

          <div className={styles.includes}>
            <p className={styles.tableCaption}>{integration.title}</p>
            <ul className={styles.includesList}>
              {integration.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
          <p className={styles.assistantQuotaNote}>
            <strong>90 perguntas incluídas por mês, por empresa.</strong>{" "}
            Pesquisas por texto, filtros, gráficos e exportações não consomem
            essa franquia. Sem cobrança automática por perguntas extras.
          </p>
        </div>
      </div>
    </section>
  );
}

/**
 * Teste grátis.
 *
 * Absorveu a antiga seção <Boundaries />. Os limites declarados continuam na
 * página — e num lugar melhor: encostados no botão, onde respondem a última
 * objeção em vez de interromper a narrativa no meio.
 */
export function Trial() {
  return (
    <section className={styles.section}>
      <div className={`${styles.container} ${styles.recede}`}>
        <div className={`${styles.trial} ${styles.reveal}`}>
          <div>
            <p className={styles.eyebrow}>
              <span className={styles.eyebrowTime}>00:00</span>
              <span>Teste grátis</span>
            </p>
            <h2 className={styles.h2}>Escolha como testar, sem cartão.</h2>
            <p className={styles.lede}>
              {trialIsLive
                ? "Teste por 24 horas com 1 câmera ou por 60 minutos com até 6 câmeras. O relógio só começa após a prontidão e sua confirmação; depois, você tem 7 dias para explorar os resultados."
                : "Existem modalidades de 24 horas com 1 câmera ou 60 minutos com até 6. O início depende da prontidão e da sua confirmação."}
            </p>
          </div>

          <div className={`${styles.trialFacts} ${styles.stagger}`}>
            {trialFacts.map((fact) => (
              <div className={styles.trialFact} key={fact.label}>
                <b className={styles.mono}>{fact.value}</b>
                <span>{fact.label}</span>
              </div>
            ))}
          </div>

          <div>
            <div className={styles.actions}>
              <CtaLink cta={trialCta} variant="primary" />
            </div>
            <p className={styles.trialNote}>{trialNote}</p>
          </div>
        </div>

        <div className={`${styles.includes} ${styles.reveal}`}>
          <p className={styles.tableCaption}>Sem surpresas</p>
          <div className={`${styles.boundaryGrid} ${styles.stagger}`}>
            {boundaries.map((item) => (
              <p className={styles.boundaryItem} key={item}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 12h14" strokeLinecap="round" />
                </svg>
                {item}
              </p>
            ))}
          </div>
          <p className={styles.scaleNote}>{compatibility.exception}</p>
        </div>
      </div>
    </section>
  );
}

export function Faq() {
  const cardEnabled = cardBillingEnabled();
  return (
    <section className={`${styles.section} ${styles.sectionDeep}`} id="duvidas">
      <div className={`${styles.container} ${styles.recede}`}>
        <div className={`${styles.sectionHead} ${styles.wipe}`}>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowTime}>—</span>
            <span>Dúvidas</span>
          </p>
          <h2 className={styles.h2}>As perguntas que sempre chegam.</h2>
        </div>

        <div className={`${styles.faqList} ${styles.stagger}`}>
          {faq.map((item) => (
            <details className={styles.faqItem} key={item.q}>
              <summary>{item.q}</summary>
              <p className={styles.faqAnswer}>
                {item.q === "Como é o pagamento?"
                  ? cardEnabled
                    ? "Pix ou cartão de crédito conforme as opções liberadas no checkout InfinitePay. O pagamento é por fatura; não existe cobrança automática no cartão."
                    : "O pagamento disponível é Pix, por fatura, sem cobrança automática. Não precisa de cartão para testar."
                  : item.a}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Closing() {
  return (
    <section className={styles.closingWrap}>
      <div className={`${styles.container} ${styles.closing}`}>
        <div>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowTime}>19:47</span>
            <span>Depois do fechamento</span>
          </p>
          <h2 className={styles.h2}>Suas câmeras já gravam. Falta alguém lembrar.</h2>
        </div>
        <div className={styles.actions}>
          <CtaLink cta={primaryCta} variant="primary" />
          <CtaLink cta={secondaryCta} variant="ghost" />
        </div>
      </div>
    </section>
  );
}
