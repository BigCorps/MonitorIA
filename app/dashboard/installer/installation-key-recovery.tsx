"use client";

import { useState, useTransition } from "react";
import { authorizeV104InstallationEnrollmentAction, authorizeV104LostKeyRecoveryAction } from "./pair/actions";

type Result = Awaited<ReturnType<typeof authorizeV104InstallationEnrollmentAction>>;
type LostKeyResult = Awaited<ReturnType<typeof authorizeV104LostKeyRecoveryAction>>;

/**
 * Ação restrita ao card do computador, sem novas seções do dashboard.
 * O servidor revalida owner/admin e organization_id antes de alterar grants.
 */
export function InstallationKeyRecovery({ agentId, canEnroll, canRecover }: {
  agentId: string;
  canEnroll: boolean;
  canRecover: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Result | null>(null);
  const [lostKeyResult, setLostKeyResult] = useState<LostKeyResult | null>(null);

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

  function authorizeLostKeyRecovery() {
    if (pending || !canRecover) return;
    // This is a sensitive action. Re-confirm intent on the actual device
    // card: authorizing this short-lived exception permits the new local key
    // to replace the old one, with bearer AND new-key possession still needed.
    const approved = window.confirm(
      "Recuperar a chave de segurança somente se este computador perdeu a chave original? " +
      "Esta autorização dura 15 minutos. Não utilize para uma simples desconexão de rede.",
    );
    if (!approved) return;
    startTransition(async () => {
      try {
        setLostKeyResult(await authorizeV104LostKeyRecoveryAction(agentId));
      } catch {
        setLostKeyResult({ status: "error" });
      }
    });
  }

  const lostKeyMessages: Record<LostKeyResult["status"], string> = {
    authorized: "Recuperação autorizada por 15 minutos. A instalação tentará restaurar a proteção ao se conectar.",
    paused: "Recuperação de chave não habilitada neste ambiente.",
    not_protected: "Este computador ainda não possui uma chave registrada. Use Concluir proteção.",
    denied: "Você não pode autorizar a recuperação deste computador.",
    error: "Falha ao autorizar recuperação. Nenhuma chave foi alterada.",
  };

  const messages: Record<Result["status"], string> = {
    authorized: "Autorizado por 30 minutos. O computador concluirá a proteção automaticamente quando estiver conectado.",
    already_protected: "Proteção da instalação já ativada.",
    paused: "Ativação de segurança temporariamente indisponível.",
    denied: "Você não tem permissão para autorizar este computador.",
    error: "Não foi possível autorizar agora. Nenhuma configuração foi alterada.",
  };

  return (
    <div style={{ marginTop: 12, display: "grid", gap: 7 }}>
      {canEnroll ? (
        <button
          type="button"
          className="panel-secondary-action"
          disabled={pending}
          onClick={authorize}
          style={{ justifySelf: "start" }}
        >
          {pending ? "Verificando..." : "Concluir proteção do computador"}
        </button>
      ) : null}
      {canRecover ? (
        <button
          type="button"
          className="panel-secondary-action"
          disabled={pending}
          onClick={authorizeLostKeyRecovery}
          style={{ justifySelf: "start" }}
        >
          {pending ? "Verificando..." : "Recuperar chave de segurança"}
        </button>
      ) : null}
      {result ? (
        <p role="status" aria-live="polite" style={{ fontSize: 12, margin: 0 }}>
          {messages[result.status]}
        </p>
      ) : null}
      {lostKeyResult ? (
        <p role="status" aria-live="polite" style={{ fontSize: 12, margin: 0 }}>
          {lostKeyMessages[lostKeyResult.status]}
        </p>
      ) : null}
    </div>
  );
}
