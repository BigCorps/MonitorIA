/** Apenas apresentação da fila. Não autoriza instalações nem altera estados. */
export type CloudAssistedOperatorState =
  | "aguardando"
  | "diagnosticando"
  | "conectando"
  | "validando"
  | "pronto"
  | "incompativel";

const LABELS: Record<CloudAssistedOperatorState, string> = {
  aguardando: "Aguardando atendimento",
  diagnosticando: "Diagnóstico",
  conectando: "Preparando conexão",
  validando: "Verificando imagem",
  pronto: "Conexão pronta",
  incompativel: "Avaliação encerrada",
};

export function cloudOperatorStateLabel(state: string): string {
  return Object.hasOwn(LABELS, state)
    ? LABELS[state as CloudAssistedOperatorState]
    : "Estado não identificado";
}

export function summarizeCloudOperatorQueue(
  rows: readonly { state: string }[],
) {
  const summary = { total: rows.length, pending: 0, inProgress: 0, ready: 0, closed: 0 };
  for (const row of rows) {
    if (row.state === "aguardando") summary.pending++;
    else if (["diagnosticando", "conectando", "validando"].includes(row.state)) {
      summary.inProgress++;
    } else if (row.state === "pronto") summary.ready++;
    else summary.closed++;
  }
  return summary;
}
