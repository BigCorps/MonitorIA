"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/src/lib/supabase/client";
import styles from "./oauth-consent.module.css";

type Organization = { id: string; name: string; role: string };
type ConsentDetails = { clientName: string; scopes: string[] };

export function OAuthConsentClient({
  authorizationId, organizations,
}: {
  authorizationId: string;
  organizations: Organization[];
}) {
  const request = useRef<ReturnType<ReturnType<typeof createClient>["auth"]["oauth"]["getAuthorizationDetails"]> | null>(null);
  const [state, setState] = useState<"loading" | "consent" | "unavailable">("loading");
  const [details, setDetails] = useState<ConsentDetails | null>(null);

  useEffect(() => {
    let active = true;

    // Uma só solicitação por montagem, inclusive em React StrictMode:
    // OAuth auto-approval pode consumir o authorization_id no primeiro GET.
    try {
      if (!request.current) {
        request.current = createClient().auth.oauth.getAuthorizationDetails(authorizationId);
      }
      void request.current.then(({ data, error }) => {
        if (!active) return;
        if (error || !data) {
          setState("unavailable");
          return;
        }
        if (!("authorization_id" in data)) {
          // A concessão já existia. O Supabase enviou o destino oficial
          // com código e state; não fazemos novas leituras dessa autorização.
          window.location.replace(data.redirect_url);
          return;
        }
        setDetails({
          clientName: String(data.client?.name ?? "Aplicativo de IA"),
          scopes: String(data.scope ?? "").split(" ").filter(Boolean),
        });
        setState("consent");
      }).catch(() => {
        if (active) setState("unavailable");
      });
    } catch {
      setState("unavailable");
    }

    return () => { active = false; };
  }, [authorizationId]);

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <div className={styles.brand}>
          <img src="/favicon.svg" alt="" width={38} height={38} />
          <span>MonitorIA.cam</span>
        </div>

        {state === "loading" && (
          <>
            <span className={styles.eyebrow}>AUTORIZAÇÃO SEGURA</span>
            <h1>Validando a conexão</h1>
            <p className={styles.lead}>Conferindo sua solicitação para continuar no aplicativo de inteligência artificial.</p>
          </>
        )}

        {state === "unavailable" && (
          <>
            <h1>Solicitação já utilizada ou expirada</h1>
            <p className={styles.lead}>
              A autorização não pode ser reutilizada. Volte ao aplicativo em
              que iniciou a conexão e confira se a MonitorIA já está conectada.
              Caso não esteja, inicie uma nova conexão por lá. Isso não altera
              o acesso às suas câmeras.
            </p>
            <div className={styles.warning}>
              Por segurança, não reutilizamos autorizações antigas nem enviamos
              novos códigos automaticamente.
            </div>
          </>
        )}

        {state === "consent" && details && (
          <>
            <span className={styles.eyebrow}>AUTORIZAÇÃO SEGURA</span>
            <h1>Conectar {details.clientName}</h1>
            <p className={styles.lead}>
              O aplicativo poderá consultar os dados das organizações que você
              selecionar. Ele não poderá apagar eventos, alterar câmeras ou mudar
              configurações.
            </p>

            <form action="/api/oauth/decision" method="post">
              <input type="hidden" name="authorization_id" value={authorizationId} />
              <fieldset>
                <legend>Organizações autorizadas</legend>
                <div className={styles.organizations}>
                  {organizations.map((organization) => (
                    <label key={organization.id}>
                      <input type="checkbox" name="organization_ids"
                        value={organization.id} defaultChecked />
                      <span><strong>{organization.name}</strong><small>{organization.role}</small></span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className={styles.permissions}>
                <strong>O aplicativo poderá:</strong>
                <ul>
                  <li>listar locais e câmeras autorizadas;</li>
                  <li>consultar eventos, estados e sessões operacionais;</li>
                  <li>consultar resumos, comparações e insights;</li>
                  <li>consultar descrições probabilísticas de pessoas e veículos, quando presentes;</li>
                  <li>solicitar evidências visuais disponíveis por links temporários.</li>
                </ul>
                {details.scopes.length ? (
                  <small>Escopos OAuth: {details.scopes.join(", ")}</small>
                ) : null}
              </div>

              <div className={styles.warning}>
                Pessoas e veículos são tratados como correspondências visuais
                prováveis. A MonitorIA não oferece reconhecimento facial por este
                conector. As imagens podem mostrar pessoas que não utilizam
                a MonitorIA. Sua organização deve informar os envolvidos sobre
                o monitoramento e cumprir os requisitos aplicáveis de privacidade
                e consentimento.
              </div>
              <div className={styles.actions}>
                <button name="decision" value="deny" className={styles.deny}>Cancelar</button>
                <button name="decision" value="approve" className={styles.approve}
                  disabled={!organizations.length}>Autorizar acesso</button>
              </div>
            </form>
          </>
        )}

        <footer>
          <a href="/integrations/monitoria-mcp/privacy">Privacidade</a>
          <a href="/integrations/monitoria-mcp/terms">Termos</a>
          <a href="/integrations/monitoria-mcp/support">Suporte</a>
        </footer>
      </section>
    </main>
  );
}
