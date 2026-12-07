import { appConfig } from "./app-config";

export const vipQuoteUrl = `https://wa.me/${appConfig.whatsappNumber}?text=${encodeURIComponent("Olá! Quero saber mais sobre a MonitorIA VIP e solicitar uma proposta personalizada para minha empresa.")}`;

export const vipHero = {
  kicker: "MonitorIA VIP · Operações em escala",
  titleFirst: "Dezenas de câmeras.",
  titleSecond: "Uma operação pesquisável.",
  lede:
    "Transforme acontecimentos das câmeras da sua empresa em informações pesquisáveis com IA. Investigue diferentes locais, períodos e evidências sem revisar câmera por câmera.",
  note:
    "Projetos a partir de 10 câmeras, dimensionados individualmente · Demonstração e implantação assistidas",
} as const;

export const vipProof = [
  {
    value: "10+ câmeras",
    label: "Projetos desenhados para operações que já trabalham em escala.",
  },
  {
    value: "Análise detalhada",
    label: "O nível máximo de análise em todas as câmeras do Projeto VIP.",
  },
  {
    value: "Pesquisa IA",
    label: "Pergunte sobre horários, locais, continuidade, saúde, rotinas e processos.",
  },
  {
    value: "Especialista",
    label: "Implantação e piloto acompanhados do início à prova de valor.",
  },
] as const;

export const vipSectors = [
  {
    value: "Múltiplos locais",
    label:
      "Uma visão para matriz, filiais, fábricas, centros logísticos e áreas críticas — sem perder o contexto de cada ambiente.",
    sector: "Médias e Grandes empresas",
    tone: "enterprise",
    media: "sector-store",
  },
  {
    value: "Mais evidência",
    label:
      "Sua equipe chega mais rápido ao que merece atenção, cruza acontecimentos e reduz o tempo gasto procurando trechos.",
    sector: "Empresas de segurança e monitoramento",
    tone: "security",
    media: "sector-forecourt",
  },
  {
    value: "Longos períodos",
    label:
      "Câmeras ao vivo e gravações locais viram uma base consultável por tempo, ambiente, acontecimento e contexto observável.",
    sector: "Indústrias, centros logísticos e redes com múltiplas unidades",
    tone: "science",
    media: "sector-warehouse",
  },
] as const;

export const vipProblems = [
  {
    title: "Quanto mais câmeras, mais difícil achar o que importa",
    text:
      "A operação cresce, mas o tempo da equipe não. O problema deixa de ser gravar e passa a ser localizar o minuto certo entre dezenas de fontes.",
  },
  {
    title: "Um acontecimento raramente cabe em uma câmera só",
    text:
      "Pessoas, veículos e processos atravessam ambientes. Sem continuidade, a equipe recebe fragmentos e precisa reconstruir a história manualmente.",
  },
  {
    title: "A câmera pode estar ligada e ainda assim não estar servindo",
    text:
      "Imagem congelada, escura, obstruída ou fora do lugar só costuma aparecer quando alguém precisa da gravação. Em escala, isso vira risco operacional.",
  },
] as const;

export const vipValueSteps = [
  {
    time: "08:12",
    kicker: "Escala",
    title: "Veja a operação como um conjunto, não como uma parede de telas",
    text:
      "Projetos, locais e câmeras ficam organizados numa mesma estrutura. A equipe continua sabendo onde aconteceu, mas deixa de depender de abrir fonte por fonte.",
    scene: "multi-site",
  },
  {
    time: "10:36",
    kicker: "Pesquisa",
    title: "Pergunte à operação inteira com as suas palavras",
    text:
      "Procure acontecimentos por período, local e contexto. Compare câmeras, investigue continuidade e chegue ao horário e às evidências sem navegar relatório por relatório.",
    scene: "search",
  },
  {
    time: "14:22",
    kicker: "Prioridade",
    title: "Seu time trabalha no que exige atenção — não no que apenas aconteceu",
    text:
      "Acontecimentos, saúde das câmeras e sinais operacionais ficam estruturados para revisão. Isso reduz triagem manual e ajuda a concentrar pessoas no que pede decisão.",
    scene: "security",
  },
  {
    time: "18:40",
    kicker: "Prova",
    title: "Veja valor no seu próprio ambiente antes de contratar",
    text:
      "O piloto usa até 6 câmeras reais da operação em análise detalhada. Os 60 minutos só começam depois da prontidão técnica e geram uma prova de valor para a decisão.",
    scene: "science",
  },
] as const;

export const vipUnderstands = [
  {
    title: "Acontecimentos completos",
    text:
      "Entradas, esperas, entregas, passagens e interações deixam de ser registros isolados e ganham horário, local e evidência.",
  },
  {
    title: "Continuidade entre câmeras",
    text:
      "O mesmo movimento pode ser acompanhado entre ambientes como correspondência provável, ajudando a reconstruir sequências sem identificação biométrica.",
  },
  {
    title: "Saúde das câmeras",
    text:
      "Disponibilidade e degradação visual entram no contexto: imagem congelada, escura, obstruída ou fora do padrão deixa de ser descoberta tarde demais.",
  },
  {
    title: "Rotinas",
    text:
      "Abertura, fechamento, movimento recorrente e outros padrões operacionais podem ser consultados e comparados ao longo do tempo.",
  },
  {
    title: "Integração com PDV",
    text:
      "Associe vendas a acontecimentos do caixa e evidências. Implantação assistida com PDV Legal e outros sistemas de venda compatíveis.",
  },
  {
    title: "Avisos inteligentes",
    text:
      "Defina situações de atenção e receba avisos por WhatsApp ou Push, conforme canais, regras e autorizações habilitados no Projeto.",
  },
] as const;

export const vipAssistantExamples = [
  "O que aconteceu depois do fechamento nas quatro unidades?",
  "Em quais câmeras este veículo apareceu hoje?",
  "Qual câmera apresentou degradação durante a madrugada?",
  "Houve movimento fora da rotina no centro de distribuição?",
  "Compare o processo desta semana com o período anterior.",
] as const;

export const vipAssistantIncludes = [
  "Pesquisa por período, câmera, local e contexto",
  "Continuidade provável entre câmeras",
  "Saúde histórica das câmeras",
  "Rotinas e processos configurados",
  "Evidências ligadas à resposta",
  "Acesso também por integrações MCP autorizadas",
] as const;

export const vipSolutionProfiles = [
  { badge: "Inteligência operacional", title: "Operações empresariais", summary: "Empresas, indústrias e ambientes críticos que precisam de análise e acompanhamento." },
  { badge: "Múltiplas unidades", title: "Redes e franquias", summary: "Inteligência centralizada para diferentes locais, com contexto de cada unidade." },
  { badge: "Alta escala", title: "Grandes operações", summary: "Centrais de monitoramento e projetos especiais com alta densidade de câmeras." },
] as const;

export const vipTrialFacts = [
  { value: "60 min", label: "de análise real acompanhada" },
  { value: "Até 6", label: "câmeras reais no piloto" },
  { value: "Detalhado", label: "em todas as câmeras testadas" },
  { value: "Sem cartão", label: "a decisão vem depois da prova de valor" },
] as const;

export const vipBoundaries = [
  "Você não precisa criar conta agora: a avaliação vem antes do convite.",
  "O relógio do piloto não corre durante instalação, conexão ou calibração.",
  "Não exige trocar as câmeras compatíveis que você já usa.",
  "Não usa reconhecimento facial nem leitura automática de placas.",
  "O Projeto só segue para cobrança depois de proposta e aceite.",
] as const;

export const vipFaq = [
  {
    q: "Para quem a MonitorIA VIP foi feita?",
    a:
      "Para operações a partir de 10 câmeras que precisam de uma implantação acompanhada e de inteligência em escala: grandes empresas, indústrias, redes com múltiplas unidades e operações de segurança.",
  },
  {
    q: "Qual é a diferença entre a MonitorIA padrão e a MonitorIA VIP?",
    a:
      "No VIP, todas as câmeras usam o nível máximo de análise, o contrato é por Projeto, a capacidade é dimensionada conforme a operação, implantação assistida, piloto acompanhado de 60 minutos e uma camada própria para Projetos e recursos avançados.",
  },
  {
    q: "Preciso trocar minhas câmeras?",
    a:
      "Não quando a fonte já é compatível com a MonitorIA. O Projeto pode aproveitar câmeras conectadas por equipamentos existentes e também trabalhar com gravações locais em diferentes ambientes operacionais. A compatibilidade é validada antes do piloto.",
  },
  {
    q: "O piloto começa quando eu preencher o formulário?",
    a:
      "Não. O formulário apenas inicia a avaliação comercial. Se o cenário fizer sentido, um especialista cria o Projeto e envia um convite. Os 60 minutos só começam depois de Agent, câmeras, contexto e prontidão estarem concluídos.",
  },
  {
    q: "A MonitorIA identifica pessoas pelo rosto ou lê placas?",
    a:
      "Não. O produto trabalha com acontecimentos e contexto observável, sem reconhecimento facial e sem leitura automática de placas. Continuidade entre câmeras é tratada como correspondência provável, não como identidade.",
  },
  {
    q: "Como consultar os valores da MonitorIA VIP?",
    a: "Cada operação recebe uma proposta individual, considerando a quantidade de câmeras, a estrutura e os objetivos do Projeto. Fale com nossa equipe pelo WhatsApp para solicitar uma avaliação.",
  },
  {
    q: "Como funciona o pagamento?",
    a:
      "Após proposta e aceite, o Projeto pode ser pago por Pix ou cartão de crédito no checkout da BigCorps com InfinitePay. As condições são apresentadas na proposta e não há cobrança automática no cartão.",
  },
  {
    q: "O VIP se integra a sistemas de PDV?",
    a: "Sim. O VIP oferece integração assistida com PDVs compatíveis, incluindo PDV Legal, para relacionar vendas e acontecimentos com evidências. A implantação exige avaliação e homologação do cenário.",
  },
  {
    q: "O VIP envia avisos inteligentes?",
    a: "Sim. Configure avisos por acontecimento, com WhatsApp e Push conforme os canais habilitados, consentimento, regras e limites do Projeto.",
  },
  {
    q: "Como usar assistentes como ChatGPT e Claude?",
    a: "Quando habilitadas e autorizadas, as integrações MCP permitem consultar informações disponíveis do Projeto por assistentes compatíveis, incluindo ChatGPT e Claude.",
  },
  {
    q: "Posso usar a Pesquisa IA em muitas câmeras?",
    a:
      "Sim. A Pesquisa IA do VIP foi desenhada para consultar o contexto do Projeto: períodos, locais, câmeras, saúde, rotinas, processos e continuidades. O saldo de interações segue a política comercial da conta e pode receber pacotes adicionais.",
  },
] as const;

// Pix e cartão são opções da proposta, que continua assistida.


/** Candidate copy is preview-only; the production contract remains unchanged. */
export function vipCommercialCopyEnabled(env: Record<string, string | undefined> = process.env) {
  return env.VERCEL_ENV === "preview" && env.MONITORIA_COMMERCIAL_PREVIEW_ENABLED === "1";
}

export function vipCommercialLandingCopy(candidate: boolean) {
  if (!candidate) return {
    hero: vipHero, proof: vipProof, profiles: vipSolutionProfiles, faq: vipFaq,
    solutionIntro: "Desenvolvemos uma proposta de acordo com a estrutura, os objetivos e as necessidades da sua empresa. Todas as câmeras VIP trabalham no modo Detalhado.",
    minimumCameras: 10,
    contactProof: "A partir de 10 câmeras",
    websiteDescription: "Inteligência operacional para grandes empresas, empresas de segurança e projetos científicos com 10 ou mais câmeras.",
  };
  return {
    hero: { ...vipHero, note: "Atendimento prioritário · Operações em escala, parceiros e projetos com integração" },
    proof: [
      { value: "Projetos especiais", label: "Avaliação individual de operações em escala e integrações." },
      { value: "Por câmera", label: "Recursos dimensionados conforme a necessidade de cada ambiente." },
      vipProof[2], vipProof[3],
    ],
    profiles: [
      vipSolutionProfiles[0],
      { ...vipSolutionProfiles[1], summary: "Inteligência centralizada para diferentes locais e avaliação de integrações com sistemas compatíveis." },
      { ...vipSolutionProfiles[2], badge: "Alta escala e parcerias", summary: "Centrais de monitoramento, parceiros e projetos especiais com acompanhamento prioritário." },
    ],
    faq: vipFaq.map((item, index) => index === 0 ? {
      ...item, a: "Para operações em escala, parceiros e projetos com integrações ou necessidades especiais. A equipe avalia cada cenário individualmente.",
    } : index === 1 ? {
      ...item, a: "O VIP oferece atendimento prioritário e avaliação especializada de projetos, integrações e implantação. Os recursos e as modalidades de cada câmera serão definidos na proposta, após a homologação comercial.",
    } : item),
    solutionIntro: "Avaliação individual para operações em escala, parceiros e projetos com integração. Os recursos de cada câmera serão definidos na proposta.",
    minimumCameras: 1,
    contactProof: "Projetos avaliados individualmente",
    websiteDescription: "Inteligência operacional para operações em escala, parceiros e projetos com integração e acompanhamento prioritário.",
  };
}
