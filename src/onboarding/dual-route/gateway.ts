import type {
  CloudAssistedGateway,
  CloudAssistedIntake,
  CloudAssistedStatusSnapshot,
  CloudAssistedSubmitResult,
} from "./contract";
import { buildCloudHandoffMessage, buildCloudHandoffUrl, validateCloudIntake } from "./intake";

/**
 * Gateway sem backend: valida as respostas e prepara a conversa com a
 * equipe da MonitorIA. Não grava nada em servidor, não cria teste e não
 * recebe credenciais. `getStatus` devolve null porque não há serviço que
 * informe andamento; a interface então não inventa estados posteriores.
 */
export function createConversationHandoffGateway(options: {
  whatsappNumber: string;
  siteName?: string;
}): CloudAssistedGateway {
  return {
    id: "conversation-handoff",
    acceptsCredentials: false,
    async submit(intake: CloudAssistedIntake): Promise<CloudAssistedSubmitResult> {
      const validation = validateCloudIntake(intake);
      if (!validation.ok) {
        return {
          kind: "rejected",
          message: "Revise as respostas destacadas antes de enviar.",
        };
      }
      const message = buildCloudHandoffMessage(validation.intake, options.siteName);
      return {
        kind: "handoff",
        channel: "whatsapp",
        url: buildCloudHandoffUrl(options.whatsappNumber, message),
      };
    },
    async getStatus(): Promise<CloudAssistedStatusSnapshot | null> {
      return null;
    },
  };
}
