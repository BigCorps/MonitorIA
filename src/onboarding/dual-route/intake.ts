import {
  CLOUD_CAMERA_COUNT_MAX,
  CLOUD_CAMERA_COUNT_MIN,
  CLOUD_NOTES_MAX,
  CLOUD_TEXT_MAX,
  ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION,
  isCloudSystemKind,
  type CloudAssistedIntake,
  type CloudDiagnosis,
  type CloudViewingPlace,
  CLOUD_VIEWING_PLACES,
} from "./contract";
import { systemKindOptions, viewingPlaceOptions } from "./copy";

/**
 * Padrões que indicam credencial, endereço de rede ou link de vídeo.
 * O assistente recusa esses dados antes de qualquer envio.
 */
const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /\b(senha|password|passwd|pwd|login|usu[aá]rio|user(name)?|token|chave|pin)\s*[:=]/i,
  /\b(senha|password)\s+(é|eh|e)\s+\S+/i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s]*@/i,
  /\b(rtsp|rtmp|onvif|http|https):\/\//i,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
  /\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){4,7}\b/i,
  /\b(?:[a-z0-9-]+\.)+[a-z]{2,}:\d{2,5}\b/i,
  /\blocalhost\b/i,
  /\b(c[oó]digo\s+de\s+verifica[cç][aã]o|verification\s+code)\b/i,
];

export function containsSensitiveData(value: string): boolean {
  const text = value.normalize("NFKC");
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(text));
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function clampCameraCount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return CLOUD_CAMERA_COUNT_MIN;
  return Math.min(CLOUD_CAMERA_COUNT_MAX, Math.max(CLOUD_CAMERA_COUNT_MIN, Math.trunc(parsed)));
}

export function createEmptyCloudIntake(cameraCount = 1): CloudAssistedIntake {
  return {
    contractVersion: ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION,
    route: "cloud_assisted",
    systemKind: "unknown",
    brand: "unknown",
    brandOther: "",
    model: "",
    appName: "",
    providerName: "",
    viewingPlace: "unknown",
    cameraCount: clampCameraCount(cameraCount),
    notes: "",
  };
}

export type CloudIntakeField = "brandOther" | "model" | "appName" | "providerName" | "notes";

export type CloudIntakeValidation =
  | { ok: true; intake: CloudAssistedIntake }
  | { ok: false; errors: Partial<Record<CloudIntakeField | "systemKind", string>> };

const SENSITIVE_MESSAGE =
  "Parece que aqui há senha, endereço ou código de acesso. Apague essa parte: a MonitorIA não pede esses dados agora.";

/** Normaliza e valida as respostas. Nunca devolve dado sensível. */
export function validateCloudIntake(input: Partial<CloudAssistedIntake>): CloudIntakeValidation {
  const errors: Partial<Record<CloudIntakeField | "systemKind", string>> = {};
  if (!isCloudSystemKind(input.systemKind)) {
    errors.systemKind = "Escolha como você vê as câmeras hoje.";
  }
  const viewingPlace: CloudViewingPlace = (CLOUD_VIEWING_PLACES as readonly string[]).includes(
    String(input.viewingPlace),
  )
    ? (input.viewingPlace as CloudViewingPlace)
    : "unknown";

  const fields: Record<CloudIntakeField, string> = {
    brandOther: cleanText(input.brandOther, CLOUD_TEXT_MAX),
    model: cleanText(input.model, CLOUD_TEXT_MAX),
    appName: cleanText(input.appName, CLOUD_TEXT_MAX),
    providerName: cleanText(input.providerName, CLOUD_TEXT_MAX),
    notes: cleanText(input.notes, CLOUD_NOTES_MAX),
  };
  for (const [key, value] of Object.entries(fields) as [CloudIntakeField, string][]) {
    if (value && containsSensitiveData(value)) errors[key] = SENSITIVE_MESSAGE;
  }

  const brand = cleanText(input.brand, CLOUD_TEXT_MAX) || "unknown";
  if (brand === "other" && !fields.brandOther) {
    errors.brandOther = "Digite a marca ou escolha “Não sei”.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    intake: {
      contractVersion: ONBOARDING_DUAL_ROUTE_CONTRACT_VERSION,
      route: "cloud_assisted",
      systemKind: input.systemKind as CloudAssistedIntake["systemKind"],
      brand,
      brandOther: brand === "other" ? fields.brandOther : "",
      model: fields.model,
      appName: fields.appName,
      providerName: fields.providerName,
      viewingPlace,
      cameraCount: clampCameraCount(input.cameraCount),
      notes: fields.notes,
    },
  };
}

export function brandLabel(intake: Pick<CloudAssistedIntake, "brand" | "brandOther">): string {
  if (intake.brand === "other") return intake.brandOther || "Outra";
  if (intake.brand === "unknown" || !intake.brand) return "Não sei";
  return intake.brand;
}

/**
 * Diagnóstico preliminar, só com as respostas do cliente. Não consulta
 * servidor, não promete compatibilidade e nunca inicia o relógio do teste.
 */
export function diagnoseCloudIntake(intake: CloudAssistedIntake): CloudDiagnosis {
  const knownBrand = intake.brand !== "unknown" && intake.brand !== "";
  const base = { startsTrialClock: false as const };

  switch (intake.systemKind) {
    case "dvr_nvr":
    case "direct_connection":
      return knownBrand
        ? {
            ...base,
            outcome: "likely_compatible",
            title: "Boa chance de funcionar",
            summary:
              "Equipamentos desse tipo costumam permitir a conexão pela internet. A equipe da MonitorIA confirma com você antes de qualquer teste.",
            nextSteps: [
              "Envie a solicitação para a equipe da MonitorIA.",
              "Tenha por perto quem instalou as câmeras, se possível.",
            ],
          }
        : {
            ...base,
            outcome: "needs_review",
            title: "Precisamos confirmar a marca",
            summary:
              "Sem a marca não dá para saber se a conexão pela internet é possível. A equipe da MonitorIA ajuda a descobrir.",
            nextSteps: [
              "Procure a marca na frente ou na etiqueta do aparelho.",
              "Se preferir, envie uma foto do aparelho pela conversa.",
            ],
          };
    case "vms":
      return {
        ...base,
        outcome: "needs_review",
        title: "Depende do sistema usado",
        summary:
          "Alguns sistemas de monitoramento permitem compartilhar as câmeras, outros não. A equipe da MonitorIA verifica com você e, se precisar, com a empresa responsável.",
        nextSteps: [
          "Informe o nome da empresa ou do sistema.",
          "Avise a empresa de monitoramento que você quer usar a MonitorIA.",
        ],
      };
    case "app_camera":
    case "cloud_recording":
      return {
        ...base,
        outcome: "needs_review",
        title: "Precisa de confirmação",
        summary:
          "Muitas câmeras de aplicativo e serviços de nuvem só mostram a imagem dentro do próprio aplicativo. A equipe da MonitorIA confirma se o seu permite a conexão antes de qualquer teste ou cobrança.",
        nextSteps: [
          "Informe o nome do aplicativo ou do serviço.",
          "Se não for possível, mostramos outras opções, como usar um computador no local.",
        ],
      };
    case "unknown":
    default:
      return {
        ...base,
        outcome: "needs_review",
        title: "Vamos descobrir juntos",
        summary:
          "Com as suas respostas a equipe da MonitorIA identifica o equipamento e explica o caminho mais simples.",
        nextSteps: [
          "Envie uma foto do aparelho ou da câmera pela conversa.",
          "Diga onde você costuma assistir às câmeras.",
        ],
      };
  }
}

/** Resumo para a conversa assistida. Contém somente dados não sensíveis. */
export function buildCloudHandoffMessage(intake: CloudAssistedIntake, siteName?: string): string {
  const lines = [
    "Olá! Quero conectar minhas câmeras à MonitorIA sem computador no local.",
    siteName ? `Local: ${cleanText(siteName, CLOUD_TEXT_MAX)}` : null,
    `Como vejo as câmeras: ${systemKindOptions[intake.systemKind].title}`,
    `Marca: ${brandLabel(intake)}`,
    intake.model ? `Modelo: ${intake.model}` : null,
    intake.appName ? `Aplicativo: ${intake.appName}` : null,
    intake.providerName ? `Empresa ou sistema: ${intake.providerName}` : null,
    `Onde assisto: ${viewingPlaceOptions[intake.viewingPlace]}`,
    `Quantidade de câmeras: ${intake.cameraCount}`,
    intake.notes ? `Observações: ${intake.notes}` : null,
    `Referência: ${intake.contractVersion}`,
  ];
  return lines.filter((line): line is string => Boolean(line)).join("\n");
}

export function buildCloudHandoffUrl(whatsappNumber: string, message: string): string {
  const digits = whatsappNumber.replace(/\D/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
