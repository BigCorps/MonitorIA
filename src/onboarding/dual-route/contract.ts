/**
 * Contrato de interface — onboarding com duas rotas (front-end apenas).
 *
 * Este arquivo é a fronteira entre a interface e um futuro serviço de
 * conexão assistida via nuvem. Nada aqui chama Supabase, Agent, pagamento
 * ou cria cobrança/teste. O backend, quando homologado, deve implementar
 * `CloudAssistedGateway` sem alterar estes tipos.
 *
 * Regras fixas do contrato:
 * - nunca transportar senha, usuário, endereço de rede, porta ou link de vídeo;
 * - o diagnóstico é local e NÃO inicia o relógio do teste (24 horas ou 60 minutos);
 * - nenhum estado promete acesso por aplicativo/nuvem fechada antes da confirmação humana;
 * - o caminho "Tenho um computador no local" continua usando instalador,
 *   código de conexão e descoberta sem nenhuma mudança.
 */

export const ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION = "onboarding-dual-route.v1" as const;

/** As duas opções principais exibidas no primeiro acesso. */
export const ONBOARDING_ROUTES = ["local_computer", "cloud_assisted"] as const;
export type OnboardingRoute = (typeof ONBOARDING_ROUTES)[number];

/** Como o cliente vê as câmeras hoje. */
export const CLOUD_SYSTEM_KINDS = [
  "dvr_nvr",
  "vms",
  "app_camera",
  "cloud_recording",
  "direct_connection",
  "unknown",
] as const;
export type CloudSystemKind = (typeof CLOUD_SYSTEM_KINDS)[number];

/** Onde o cliente costuma assistir às câmeras (pista não sensível). */
export const CLOUD_VIEWING_PLACES = ["phone", "tv_monitor", "monitoring_company", "browser", "unknown"] as const;
export type CloudViewingPlace = (typeof CLOUD_VIEWING_PLACES)[number];

export const CLOUD_CAMERA_COUNT_MIN = 1;
export const CLOUD_CAMERA_COUNT_MAX = 64;
export const CLOUD_TEXT_MAX = 80;
export const CLOUD_NOTES_MAX = 400;

/** Dados recolhidos pelo assistente — todos não sensíveis. */
export type CloudAssistedIntake = {
  contractVersion: typeof ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION;
  route: "cloud_assisted";
  systemKind: CloudSystemKind;
  /** Marca escolhida na lista, "other" ou "unknown". */
  brand: string;
  /** Marca digitada quando `brand === "other"`. */
  brandOther: string;
  /** Modelo do equipamento, se o cliente souber. */
  model: string;
  /** Nome do aplicativo usado para ver as câmeras, se houver. */
  appName: string;
  /** Nome da empresa de monitoramento ou do sistema, se houver. */
  providerName: string;
  viewingPlace: CloudViewingPlace;
  cameraCount: number;
  /** Observações livres; rejeitadas se parecerem credenciais ou endereços. */
  notes: string;
};

/**
 * Estados reais do caminho via nuvem. A interface só mostra um estado como
 * atual quando o gateway informar; o diagnóstico local é o único estado
 * que a própria interface pode concluir.
 */
export const CLOUD_ASSISTED_STATES = [
  "diagnosis",
  "requested",
  "connecting",
  "first_image",
  "ready",
  "incompatible",
] as const;
export type CloudAssistedState = (typeof CLOUD_ASSISTED_STATES)[number];

/** Ordem da linha do tempo; `incompatible` é um desvio, não uma etapa. */
export const CLOUD_ASSISTED_TIMELINE: readonly Exclude<CloudAssistedState, "incompatible">[] = [
  "diagnosis",
  "requested",
  "connecting",
  "first_image",
  "ready",
];

/** Resultado do diagnóstico preliminar feito no navegador. */
export type CloudDiagnosisOutcome = "likely_compatible" | "needs_review" | "likely_incompatible";

export type CloudDiagnosis = {
  outcome: CloudDiagnosisOutcome;
  /** Título curto para o cliente, sem termos técnicos. */
  title: string;
  /** Explicação do que acontece agora. */
  summary: string;
  /** O que o cliente pode fazer para ajudar. */
  nextSteps: readonly string[];
  /** Sempre false: diagnóstico nunca inicia o relógio do teste. */
  startsTrialClock: false;
};

/** Fotografia do andamento devolvida por um gateway homologado. */
export type CloudAssistedStatusSnapshot = {
  contractVersion: typeof ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION;
  state: CloudAssistedState;
  /** ISO 8601 da última atualização informada pelo serviço. */
  updatedAt: string;
  /** Motivo amigável quando `state === "incompatible"`. */
  reason?: string;
  /** Quantas câmeras já mostraram imagem real. */
  camerasWithImage?: number;
  /** Somente indicação: número real nunca é enviado à tela pública. */
  contactProvided?: boolean;
};

export type CloudAssistedSubmitResult =
  | { kind: "registered"; snapshot: CloudAssistedStatusSnapshot }
  /** Sem serviço homologado: a solicitação segue por conversa humana. */
  | { kind: "handoff"; channel: "whatsapp"; url: string }
  | { kind: "rejected"; message: string };

/**
 * Implementação futura (backend). Enquanto não existir, a interface usa o
 * gateway de conversa assistida, que não grava nada em servidor.
 */
export interface CloudAssistedGateway {
  readonly id: string;
  /** true somente quando houver fluxo seguro homologado para credenciais. */
  readonly acceptsCredentials: false;
  submit(intake: CloudAssistedIntake): Promise<CloudAssistedSubmitResult>;
  getStatus(): Promise<CloudAssistedStatusSnapshot | null>;
}

export function isOnboardingRoute(value: unknown): value is OnboardingRoute {
  return typeof value === "string" && (ONBOARDING_ROUTES as readonly string[]).includes(value);
}

export function isCloudSystemKind(value: unknown): value is CloudSystemKind {
  return typeof value === "string" && (CLOUD_SYSTEM_KINDS as readonly string[]).includes(value);
}
