"use client";

import { useEffect, useState } from "react";
import type { OnboardingRoute } from "@/src/onboarding/dual-route/contract";
import { routeOptions } from "@/src/onboarding/dual-route/copy";
import { CloudAssistant } from "./cloud-assistant";
import styles from "./dual-route.module.css";

/** Valores aceitos em `?rota=` (português, legíveis para o cliente). */
const ROUTE_QUERY: Record<OnboardingRoute, string> = {
  local_computer: "computador",
  cloud_assisted: "sem-computador",
};

export function routeFromQuery(value: string | null | undefined): OnboardingRoute | null {
  if (value === ROUTE_QUERY.local_computer) return "local_computer";
  if (value === ROUTE_QUERY.cloud_assisted) return "cloud_assisted";
  return null;
}

/**
 * Escolha entre as duas rotas do primeiro acesso. A rota com computador
 * recebe o conteúdo atual (instalador, código e descoberta) como `localRoute`
 * e o exibe sem nenhuma alteração.
 */
export function DualRouteChooser({
  localRoute,
  siteId,
  siteName,
  defaultCameraCount,
  whatsappNumber,
  backendEnabled = false,
  canRequest = true,
  initialRoute = null,
}: {
  localRoute: React.ReactNode;
  /** Local autorizado do contexto autenticado (nunca escolhido pelo navegador). */
  siteId: string;
  siteName: string;
  backendEnabled?: boolean;
  canRequest?: boolean;
  defaultCameraCount: number;
  whatsappNumber: string;
  initialRoute?: OnboardingRoute | null;
}) {
  const [route, setRoute] = useState<OnboardingRoute | null>(initialRoute);

  useEffect(() => {
    if (initialRoute) return;
    const fromUrl = routeFromQuery(new URLSearchParams(window.location.search).get("rota"));
    if (fromUrl) setRoute(fromUrl);
  }, [initialRoute]);

  function choose(next: OnboardingRoute | null) {
    setRoute(next);
    try {
      const url = new URL(window.location.href);
      if (next) url.searchParams.set("rota", ROUTE_QUERY[next]);
      else url.searchParams.delete("rota");
      window.history.replaceState(null, "", url);
    } catch {
      // A escolha continua válida mesmo sem atualizar o endereço.
    }
  }

  return (
    <div className={styles.dualRoute} data-route={route ?? "none"}>
      <div className={styles.routeHeading}>
        <span>PASSO 1 DE 4</span>
        <h2>Como as suas câmeras vão chegar à MonitorIA?</h2>
        <p>Escolha a opção que combina com o seu local. Dá para trocar depois.</p>
      </div>

      <div className={styles.routeGrid} role="radiogroup" aria-label="Como conectar as câmeras">
        {(Object.keys(routeOptions) as OnboardingRoute[]).map((key) => {
          const option = routeOptions[key];
          const selected = route === key;
          return (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={selected}
              className={styles.routeCard}
              data-selected={selected}
              data-dimmed={route !== null && !selected}
              onClick={() => choose(key)}
            >
              <span className={styles.routeIcon} aria-hidden="true">
                {key === "local_computer" ? (
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18Z" />
                  </svg>
                )}
              </span>
              <span className={styles.routeKicker}>{option.kicker}</span>
              <strong>{option.title}</strong>
              <span className={styles.routeDescription}>{option.description}</span>
              <span className={styles.routeAction}>{selected ? "Opção escolhida" : option.action}</span>
            </button>
          );
        })}
      </div>

      <div className={styles.privacyNote} role="note" data-testid="cloud-cost-notice">
        <strong>Dica para economizar:</strong> manter um computador com Windows ou Linux ligado na
        mesma rede das câmeras geralmente reduz o custo mensal. A conexão assistida pela
        nuvem (VM) <strong>pode chegar ao dobro do valor mensal por câmera</strong>, dependendo da
        infraestrutura necessária. O valor será informado antes da contratação.
      </div>

      {route ? (
        <div className={styles.routeSwitch}>
          <button type="button" onClick={() => choose(null)}>
            Trocar opção
          </button>
        </div>
      ) : null}

      {route === "local_computer" ? (
        <div className={styles.routePanel} data-testid="local-route">{localRoute}</div>
      ) : null}

      {route === "cloud_assisted" ? (
        <div className={styles.routePanel}>
          <CloudAssistant
            siteId={siteId}
            backendEnabled={backendEnabled}
            canRequest={canRequest}
            siteName={siteName}
            defaultCameraCount={defaultCameraCount}
            whatsappNumber={whatsappNumber}
          />
        </div>
      ) : null}
    </div>
  );
}
