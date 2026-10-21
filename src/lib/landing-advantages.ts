/**
 * Benefícios comerciais da landing Standard, separados dos contratos operacionais.
 * Integrações e evidências dependem de configuração, permissão e disponibilidade.
 */
export const standardAdvantages = [
  {
    icon: "assistant",
    title: "Suas câmeras conectadas ao ChatGPT, Claude e outros assistentes",
    description:
      "Pergunte o que aconteceu e receba os detalhes disponíveis, com a integração habilitada e autorizada.",
  },
  {
    icon: "evidence",
    title: "Evidências no momento certo",
    description:
      "Localize acontecimentos com câmera, data, horário e imagens disponíveis para conferência.",
  },
  {
    icon: "alert",
    title: "Avisos que chegam até você",
    description:
      "Configure avisos importantes pelo WhatsApp e no celular, conforme as regras e os limites do serviço.",
  },
  {
    icon: "camera",
    title: "Aproveite as câmeras que já tem",
    description:
      "Adicione inteligência às câmeras compatíveis sem precisar trocar todo o sistema.",
  },
  {
    icon: "checkout",
    title: "Vendas e imagens no mesmo contexto",
    description:
      "Relacione vendas do PDV e acontecimentos nas integrações homologadas e configuradas.",
  },
  {
    icon: "dashboard",
    title: "Uma operação, um só painel",
    description:
      "Acompanhe câmeras, locais e acessos da sua equipe em um único lugar.",
  },
  {
    icon: "history",
    title: "Seu histórico organizado",
    description:
      "Pesquise acontecimentos por câmera, período e filtros, sem procurar vídeo por vídeo.",
  },
  {
    icon: "reports",
    title: "Gráficos e relatórios úteis",
    description:
      "Visualize gráficos e exporte informações para acompanhar melhor sua operação.",
  },
] as const;

export type StandardAdvantageIcon = (typeof standardAdvantages)[number]["icon"];
