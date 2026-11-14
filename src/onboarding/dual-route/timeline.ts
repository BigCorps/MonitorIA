import {
  CLOUD_ASSISTED_TIMELINE,
  type CloudAssistedState,
  type CloudAssistedStatusSnapshot,
} from "./contract";

export type TimelineStepStatus = "done" | "current" | "pending";

export type TimelineStep = {
  state: Exclude<CloudAssistedState, "incompatible">;
  status: TimelineStepStatus;
};

export type CloudTimeline = {
  steps: TimelineStep[];
  incompatible: boolean;
  /** Pode avançar para a escolha do teste (somente quando o serviço disser "ready"). */
  canChooseTrial: boolean;
};

/**
 * Converte o estado informado pelo serviço em linha do tempo.
 * Sem informação do serviço, só o diagnóstico local pode ser concluído —
 * nenhum estado posterior é marcado como feito por suposição.
 */
export function resolveCloudTimeline(
  snapshot: CloudAssistedStatusSnapshot | null,
  diagnosisDone: boolean,
): CloudTimeline {
  if (snapshot?.state === "incompatible") {
    return {
      steps: CLOUD_ASSISTED_TIMELINE.map((state) => ({
        state,
        status: state === "diagnosis" || state === "requested" ? "done" : "pending",
      })),
      incompatible: true,
      canChooseTrial: false,
    };
  }

  if (snapshot) {
    // O estado informado é o último alcançado: ele e os anteriores estão
    // concluídos; o seguinte é o que está acontecendo agora.
    const index = CLOUD_ASSISTED_TIMELINE.indexOf(snapshot.state);
    const ready = snapshot.state === "ready";
    return {
      steps: CLOUD_ASSISTED_TIMELINE.map((state, i) => ({
        state,
        status: i <= index ? "done" : i === index + 1 ? "current" : "pending",
      })),
      incompatible: false,
      canChooseTrial: ready,
    };
  }

  return {
    steps: CLOUD_ASSISTED_TIMELINE.map((state) => ({
      state,
      status:
        state === "diagnosis"
          ? diagnosisDone ? "done" : "current"
          : state === "requested" && diagnosisDone ? "current" : "pending",
    })),
    incompatible: false,
    canChooseTrial: false,
  };
}
