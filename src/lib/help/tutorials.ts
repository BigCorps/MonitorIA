export const helpPath = "/ajuda" as const;

export const vmpayTutorial = {
  path: "/ajuda/liberacao-api-vmpay",
  title: "Como solicitar a liberação da API do VMpay para a MonitorIA",
  description:
    "Aprenda a autorizar a integração do seu sistema de vendas VMpay com a MonitorIA para conciliar vendas, identificar divergências e auxiliar na prevenção de perdas.",
  updatedAt: "2026-12-17",
} as const;

export const vmpayKeyTutorial = {
  slug: "gerar-chave-api-vmpay",
  path: "/ajuda/gerar-chave-api-vmpay",
  provider: "VMpay",
  title: "Como gerar a chave de API do VMpay",
  description: "Veja o que fazer após a liberação da API, onde consultar o passo a passo da VM Tecnologia e como combinar a configuração com a MonitorIA.",
  updatedAt: "2026-12-17",
} as const;

export const integrationTutorials = [
  vmpayKeyTutorial,
  {
    slug: "integracao-pdv-legal",
    path: "/ajuda/integracao-pdv-legal",
    provider: "PDV Legal",
    title: "Como conectar o PDV Legal à MonitorIA",
    description: "Prepare a filial e os terminais, valide a API oficial no painel e confira as vendas com as imagens das câmeras.",
    updatedAt: "2026-12-17",
  },
  {
    slug: "integracao-syndata",
    path: "/ajuda/integracao-syndata",
    provider: "Syndata",
    title: "Como conectar a Syndata à MonitorIA",
    description: "Prepare a instalação Windows, combine a configuração do conector local com a MonitorIA e valide a primeira venda por caixa.",
    updatedAt: "2026-12-17",
  },
  {
    slug: "integracao-accesys",
    path: "/ajuda/integracao-accesys",
    provider: "Accesys",
    title: "Como solicitar a configuração da integração Accesys",
    description: "Identifique o produto Accesys em uso, consulte o fornecedor sobre os relatórios disponíveis e encaminhe o cenário para avaliação da MonitorIA.",
    updatedAt: "2026-12-17",
  },
  {
    slug: "liberacao-api-touchpay",
    path: "/ajuda/liberacao-api-touchpay",
    provider: "Touchpay",
    title: "Como solicitar a liberação da API do Touchpay",
    description: "Veja o que confirmar com o suporte do Touchpay e como enviar o retorno do fornecedor para avaliação da MonitorIA.",
    updatedAt: "2026-12-17",
  },
  {
    slug: "integracao-mercatus",
    path: "/ajuda/integracao-mercatus",
    provider: "Mercatus",
    title: "Como solicitar a configuração da integração Mercatus",
    description: "Levante os dados da operação e verifique com o fornecedor como acessar as vendas do Mercatus antes de pedir a avaliação da integração.",
    updatedAt: "2026-12-17",
  },
  {
    slug: "exportar-vendas-onii",
    path: "/ajuda/exportar-vendas-onii",
    provider: "Onii",
    title: "Como exportar vendas do Onii e enviar para diagnóstico",
    description: "Prepare um relatório CSV ou Excel do Onii, revise os campos e envie o diagnóstico pela área de Integrações da MonitorIA.",
    updatedAt: "2026-12-17",
  },
] as const;

export type IntegrationTutorial = (typeof integrationTutorials)[number];

export const helpTutorials = [vmpayTutorial, ...integrationTutorials];
