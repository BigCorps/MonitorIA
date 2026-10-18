"use client";

import { useState, useTransition } from "react";
import { authorizeV104InstallationEnrollmentAction } from "./pair/actions";

type Result = Awaited<ReturnType<typeof authorizeV104InstallationEnrollmentAction>>;

/**
 * Ação restrita ao card do computador, sem novas seções do dashboard.
 * O servidor revalida owner/admin e organization_id antes de alterar grants.
 */
export function InstallationKeyRecovery({ agentId }: { agentId: string }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Result | null>(null);

  function authorize() {
    if (pending) return;
    startTransition(async () => {
      try {
        setResult(await authorizeV104InstallationEnrollmentAction(agentId));
      } catch {
        setResult({ status: "error" });
      }
    });
  }

  const messages: Record<Result["status"], string> = {
    authorized: "Autorizado por 30 minutos. O computador concluirá a proteção automaticamente quando estiver conectado.",
    already_protected: "Proteção da instalação já ativada.",
    paused: "Ativação de segurança temporariamente indisponível.",
    denied: "Você não tem permissão para autorizar este computador.",
    error: "Não foi possível autorizar agora. Nenhuma configuração foi alterada.",
  };

  return (
    <div style={{ marginTop: 12, display: "grid", gap: 7 }}>
      <button
        type="button"
        className="panel-secondary-action"
        disabled={pending}
        onClick={authorize}
        style={{ justifySelf: "start" }}
      >
        {pending ? "Verificando..." : "Concluir proteção do computador"}
      </button>
      {result ? (
        <p role="status" aria-live="polite" style={{ fontSize: 12, margin: 0 }}>
          {messages[result.status]}
        </p>
      ) : null}
    </div>
  );
}
