import type {
  CloudAssistedState,
  CloudSystemKind,
  CloudViewingPlace,
} from "./contract";

/** Textos do onboarding com duas rotas. A MonitorIA sempre no feminino. */

export const routeOptions = {
  local_computer: {
    kicker: "COM COMPUTADOR NA LOJA",
    title: "Tenho um computador no local",
    description:
      "Um computador ligado na mesma rede das câmeras, DVR ou NVR. Você abre a MonitorIA nele, usa o código e ela encontra as câmeras.",
    action: "Usar o computador do local",
  },
  cloud_assisted: {
    kicker: "SEM COMPUTADOR",
    title: "Não tenho computador / Uso sistema de monitoramento",
    description:
      "Você conta como vê as câmeras hoje e a equipe da MonitorIA verifica a conexão pela internet com você. Não precisa instalar nada.",
    action: "Seguir sem computador",
  },
} as const;

export const systemKindOptions: Record<
  CloudSystemKind,
  { title: string; description: string; help: string }
> = {
  dvr_nvr: {
    title: "Tenho DVR ou NVR",
    description: "Um aparelho gravador ligado às câmeras, normalmente perto da TV ou do roteador.",
    help: "A marca costuma estar na frente do aparelho ou na etiqueta embaixo dele.",
  },
  vms: {
    title: "Uso um sistema de monitoramento",
    description: "Uma empresa ou central acompanha suas câmeras por um programa próprio (VMS).",
    help: "Informe o nome da empresa ou do programa. A equipe combina o acesso com ela, se for possível.",
  },
  app_camera: {
    title: "Vejo as câmeras por um aplicativo",
    description: "Câmeras Wi-Fi que você assiste pelo celular, sem gravador.",
    help: "Abra o aplicativo e veja o nome dele na tela inicial do celular.",
  },
  cloud_recording: {
    title: "Minhas câmeras gravam na nuvem",
    description: "Você contrata um serviço que guarda as gravações pela internet.",
    help: "Informe o nome do serviço contratado. Não envie o seu login.",
  },
  direct_connection: {
    title: "Câmeras ligadas direto na internet",
    description: "Cada câmera está ligada ao roteador, sem gravador nem aplicativo intermediário.",
    help: "A marca e o modelo costumam estar na etiqueta da própria câmera.",
  },
  unknown: {
    title: "Não sei",
    description: "Sem problema. Responda o que souber e a equipe da MonitorIA descobre com você.",
    help: "Uma foto do aparelho ou da câmera, enviada pela conversa, já ajuda bastante.",
  },
};

export const viewingPlaceOptions: Record<CloudViewingPlace, string> = {
  phone: "No celular",
  tv_monitor: "Numa TV ou monitor no local",
  monitoring_company: "Uma empresa de monitoramento acompanha",
  browser: "No navegador do computador",
  unknown: "Não sei",
};

/** Marcas frequentes no Brasil. "other" e "unknown" sempre ao final. */
export const brandOptions = [
  "Intelbras",
  "Hikvision",
  "Dahua",
  "Hilook",
  "Giga Security",
  "Multilaser",
  "Positivo",
  "TP-Link / Tapo",
  "Imou",
  "Ezviz",
  "Yoosee",
  "JFL",
  "Tecvoz",
  "Jortan",
] as const;

export const cloudStateCopy: Record<
  CloudAssistedState,
  { title: string; waiting: string; done: string }
> = {
  diagnosis: {
    title: "Diagnóstico",
    waiting: "Responda as perguntas para a MonitorIA avaliar seu equipamento.",
    done: "Avaliação inicial feita com as suas respostas.",
  },
  requested: {
    title: "Solicitação",
    waiting: "Envie as informações para a equipe da MonitorIA começar.",
    done: "Solicitação recebida pela equipe da MonitorIA.",
  },
  connecting: {
    title: "Conexão",
    waiting: "A equipe combina com você o jeito seguro de conectar.",
    done: "Conexão combinada e em andamento.",
  },
  first_image: {
    title: "Primeira imagem",
    waiting: "A MonitorIA aguarda a primeira imagem real das câmeras.",
    done: "A primeira imagem real chegou.",
  },
  ready: {
    title: "Pronta",
    waiting: "Depois da primeira imagem você escolhe entre 24 horas ou 60 minutos de teste.",
    done: "Tudo pronto. Agora você escolhe como quer testar.",
  },
  incompatible: {
    title: "Não foi possível conectar",
    waiting: "",
    done: "Este equipamento não permite a conexão pela internet com a MonitorIA.",
  },
};

export const trialClockNotice =
  "O teste de 24 horas ou de 60 minutos não começa agora. O relógio só começa quando a primeira imagem chegar e você confirmar.";

export const credentialsNotice =
  "Não informe senha, usuário, endereço de rede ou código de acesso. A equipe da MonitorIA só pede esse tipo de dado por um caminho seguro, quando ele estiver disponível.";
