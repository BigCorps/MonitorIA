"use client";

import { useEffect, useState } from "react";
import type { OnboardingRoute } from "@/src/onboarding/dual-route/contract";
import { CloudAssistant } from "./cloud-assistant";
import styles from "./dual-route.module.css";

/** Link legível e compatível com solicitações de conexão já existentes. */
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
 * O caminho com computador abre diretamente, sem escolha extra.
 * A conexão assistida continua disponível para quem precisa e para pedidos
 * já existentes, mas não concorre com o teste local.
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
  siteId: string;
  siteName: string;
  backendEnabled?: boolean;
  canRequest?: boolean;
  defaultCameraCount: number;
  whatsappNumber: string;
  initialRoute?: OnboardingRoute | null;
}) {
  const [route, setRoute] = useState<OnboardingRoute>(initialRoute ?? "local_computer");

  useEffect(() => {
    if (initialRoute) {
      setRoute(initialRoute);
      return;
    }
    const fromUrl = routeFromQuery(new URLSearchParams(window.location.search).get("rota"));
    if (fromUrl) setRoute(fromUrl);
  }, [initialRoute]);

  function choose(next: OnboardingRoute) {
    setRoute(next);
    try {
      const url = new URL(window.location.href);
      if (next === "cloud_assisted") url.searchParams.set("rota", ROUTE_QUERY[next]);
      else url.searchParams.delete("rota");
      window.history.replaceState(null, "", url);
    } catch {
      // A escolha continua válida mesmo sem atualizar o endereço.
    }
  }

  return (
    <div className={styles.dualRoute} data-route={route}>
      {route === "local_computer" ? (
        <>
          <div className={styles.routePanel} data-testid="local-route">{localRoute}</div>
          <div className={styles.cloudAlternative} role="note">
            <div>
              <strong>Não tem computador no local das câmeras?</strong>
              <p>
                Nossa equipe pode avaliar outras formas de conexão. Elas dependem
                da compatibilidade dos equipamentos e podem ter custo adicional.
                Tudo será explicado antes da contratação.
              </p>
            </div>
            <button type="button" onClick={() => choose("cloud_assisted")}>
              Consultar conexão sem computador
            </button>
          </div>
        </>
      ) : (
        <>
          <div className={styles.routeHeading}>
            <span>ATENDIMENTO ASSISTIDO · SEM COMPUTADOR</span>
            <h2>Vamos avaliar como conectar suas câmeras</h2>
            <p>
              Essa alternativa depende da compatibilidade dos equipamentos e
              pode exigir infraestrutura adicional. Nossa equipe apresenta as
              possibilidades e os valores antes da contratação.
            </p>
          </div>
          <div className={styles.routeSwitch}>
            <button type="button" onClick={() => choose("local_computer")}>
              Voltar para instalação no computador
            </button>
          </div>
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
        </>
      )}
    </div>
  );
}
