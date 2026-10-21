import { appConfig } from "./app-config";

/**
 * Conteúdo da landing.
 *
 * FONTE ÚNICA: docs/PRODUCT-CONTRACT.md.
 * Cada bloco referencia a seção de origem. Não adicione afirmação
 * que não exista no plano — especialmente número, prazo ou preço.
 *
 * REGRA DE LINGUAGEM (revisão de agosto/2026)
 * A página fala com dono de comércio, não com integrador. Termos que
 * NÃO entram no texto visível: ONVIF, RTSP, snapshot, metadados,
 * franquia, gateway, x64, Agent, pareamento, frame.
 * DVR e NVR ficam: o público conhece e são a prova de que falamos
 * a língua dele.
 *
 * O produto é "o MonitorIA" (masculino). Ver appConfig.slogan.
 */

/* ==========================================================================
   CHAMADAS PARA AÇÃO
   ==========================================================================

   `trialIsLive` decide para onde apontam todos os botões da página.

   true  — os CTAs levam a /login?criar=1 e a seção do teste fala no
           presente. Exige a Fase 3 do PLANO-DE-PRODUCAO concluída: tabela
           de trial, onboarding com as três etapas e o botão "Iniciar teste"
           existindo no produto. É o modo atual.

   false — os CTAs levam ao WhatsApp e a seção do teste passa para o futuro
           ("será assim"), sem prometer o que ainda não abriu. Use se a
           landing precisar ir ao ar antes da Fase 3.

   Trocar de um modo para o outro é só inverter esta constante.
   ========================================================================== */

export const trialIsLive: boolean = true;

export type Cta = {
  label: string;
  href: string;
  /** true = abre em nova aba com rel="noopener noreferrer" */
  external: boolean;
};

/** Botão principal do herói e do fechamento. */
export const primaryCta: Cta = trialIsLive
  ? { label: "Começar o teste grátis", href: "/login?criar=1", external: false }
  : { label: "Falar no WhatsApp", href: appConfig.whatsappUrl, external: true };

/** Botão secundário do herói e do fechamento. */
export const secondaryCta: Cta = trialIsLive
  ? { label: "Falar no WhatsApp", href: appConfig.whatsappUrl, external: true }
  : { label: "Ver como funciona", href: "#como-funciona", external: false };

/** Botão da seção de teste grátis. */
export const trialCta: Cta = trialIsLive
  ? { label: "Começar o teste grátis", href: "/login?criar=1", external: false }
  : { label: "Quero ser avisado quando abrir", href: appConfig.whatsappUrl, external: true };

/** Linha abaixo dos botões da seção de teste. */
export const trialNote = trialIsLive
  ? "Sem cartão de crédito. Qualquer um dos três planos pode ser testado."
  : "O teste gratuito ainda não está aberto. Fale com a gente para entrar na lista e ser avisado assim que abrir.";

/* ==========================================================================
   COMPATIBILIDADE
   ==========================================================================

   Substitui a afirmação de "99% das câmeras", que não temos como auditar
   e que o comentário no topo deste arquivo proíbe. A formulação abaixo é
   verificável, cobre a câmera de aplicativo e nomeia a exceção — o que
   converte melhor que uma porcentagem, porque responde a objeção em vez
   de criar dúvida.
   ========================================================================== */

export const compatibility = {
  /** Uma linha, para o herói. */
  short:
    "Aproveite as câmeras que já possui, desde que ofereçam vídeo compatível. Um programa roda no computador ou servidor da sua operação.",
  /** Frase da exceção, reaproveitada no FAQ e nos limites. */
  exception:
    "Câmeras limitadas à nuvem do fabricante podem não ser compatíveis. O equipamento local precisa atender aos requisitos técnicos.",
  /** Convite que abre conversa em vez de deixar a dúvida no ar. */
  invite:
    "Tem dúvidas? Envie o modelo pelo WhatsApp para avaliarmos a compatibilidade.",
} as const;

export const landingPlans = [
  {
    code: "basic",
    /** Etiqueta de posicionamento. Não repete o nome do plano. */
    badge: "Mais simples",
    name: "Essencial",
    price: "39,90",
    summary: "Para a câmera que só precisa ficar registrada.",
    history: "1 ano",
    images: "1 imagem de cada acontecimento",
    imageDetail: "o momento principal",
    clip: null,
  },
  {
    code: "standard",
    badge: "Mais escolhida",
    name: "Atenta",
    price: "79,90",
    summary: "Para atendimento, estoque e áreas de circulação.",
    history: "1 ano",
    images: "2 imagens de cada acontecimento",
    imageDetail: "começo e momento principal",
    clip: null,
  },
  {
    code: "intensive",
    badge: "Máximo detalhe",
    name: "Detalhada",
    price: "149,90",
    summary: "Para caixa, entrada e cofre.",
    history: "1 ano",
    images: "3 imagens de cada acontecimento",
    imageDetail: "começo, meio e fim",
    clip: "Trecho do acontecimento em vídeo, quando disponível, por até 30 dias",
  },
] as const;

/** §3.2 — incluído em todos os planos. */
export const planIncludes = [
  "Histórico pesquisável por 1 ano",
  "Busca por texto e filtros",
  "Assistente que responde perguntas",
  "Gráficos e evidências",
  "Exportar para planilha ou relatório",
  "Vários usuários",
  "Vários locais",
  "Programa da loja e atualizações",
  "90 perguntas ao Assistente por mês",
] as const;

/** §3.4 — desconto por posição da câmera. */
export const discountTiers = [
  { range: "1ª e 2ª câmera", off: "0%" },
  { range: "3ª e 4ª", off: "5%" },
  { range: "5ª à 8ª", off: "10%" },
  { range: "9ª à 16ª", off: "15%" },
  { range: "17ª em diante", off: "20%" },
] as const;

/** §3.4 — exemplo de fatura, reproduzido literalmente do plano. */
export const invoiceExample = {
  lines: [
    { label: "Detalhada", value: "R$ 149,90" },
    { label: "Atenta", value: "R$ 79,90" },
    { label: "Essencial · 5%", value: "R$ 37,91" },
    { label: "Essencial · 5%", value: "R$ 37,91" },
  ],
  subtotal: "R$ 309,60",
  discount: "R$ 3,99",
  total: "R$ 305,61",
} as const;

/** §3.3 — teste gratuito. */
export const trialFacts = [
  { value: "24h", label: "com 1 câmera" },
  { value: "60 min", label: "com até 6 câmeras" },
  { value: "7 dias", label: "para explorar resultados" },
  { value: "21", label: "perguntas durante o teste" },
] as const;

/**
 * §2.1 — o que o MonitorIA não será na v1.
 *
 * Reduzido de 8 para 5. Os três que saíram viraram afirmação em outro
 * lugar da página: "usa as câmeras que você já tem" foi para o herói,
 * "você instala sozinho" foi para o passo 1 do como funciona, e a leitura
 * de placas entrou junto do reconhecimento facial.
 */
export const boundaries = [
  "A gravação contínua permanece no seu equipamento",
  "Não substitui o seu DVR ou NVR",
  "Não usa reconhecimento facial nem leitura de placas",
  "Teste gratuito sem cartão",
  "Não recupera acontecimentos anteriores à ativação",
] as const;

/** §3.6 e §7.4 — instalação e descoberta. */
export const steps = [
  {
    time: "08:04",
    kicker: "Instalação",
    title: "Você instala o programa no computador da loja",
    text: "Instale o programa em um computador ou servidor compatível. O suporte pode ajudar na configuração.",
    media: "agent-install",
  },
  {
    time: "08:09",
    kicker: "Suas câmeras",
    title: "Conecte suas câmeras compatíveis",
    text: "Conecte fontes de vídeo compatíveis pelo painel e confira a prontidão antes de iniciar a análise.",
    media: "camera-discovery",
  },
  {
    time: "09:14",
    kicker: "Registro",
    title: "O que acontece vira anotação com horário",
    text: "Parado, nada é registrado. Quando alguém entra, um carro chega ou algo sai do lugar, o MonitorIA guarda horário, descrição, pessoas, veículos, objetos, áreas e imagem.",
    media: "event-capture",
  },
  {
    time: "19:47",
    kicker: "Consulta",
    title: "Você pergunta com as suas palavras",
    text: "Pesquise acontecimentos registrados pelo MonitorIA e confira horários, resumos e evidências na gravação original.",
    media: "search-answer",
  },
] as const;

/** Dores. Nenhuma estatística — não temos número verificado para citar. */
export const problems = [
  {
    title: "O HD do DVR se apaga sozinho",
    text: "Quando você lembra de procurar, o dia que interessava já foi gravado por cima.",
  },
  {
    title: "Achar um momento é rebobinar horas",
    text: "Você sabe mais ou menos o dia. Não sabe o minuto. E é o minuto que resolve.",
  },
  {
    title: "Ninguém abre a câmera por rotina",
    text: "Ela só é aberta quando algo deu errado. Todo o resto do que ela viu se perde.",
  },
] as const;

/**
 * Comparação de quanto tempo cada coisa sobrevive.
 * Antes estava fixo no JSX da seção de retenção; virou dado para a seção
 * do problema poder absorver o argumento sem duplicar seção.
 */
export const retentionScales = [
  { label: "Gravação em nuvem comum", span: "3 a 7 dias", width: "2%", mine: false },
  { label: "HD do seu DVR", span: "15 a 30 dias", width: "8%", mine: false },
  { label: "Histórico no MonitorIA.cam", span: "1 ano", width: "100%", mine: true },
] as const;

export const retentionNote =
  "O MonitorIA guarda horário, descrição, pessoas, veículos, objetos, áreas e as imagens do acontecimento. O vídeo inteiro continua no seu equipamento.";

/** Setores. Os números são fatos do produto, não resultados de cliente. */
export const sectors = [
  {
    value: "1 ano",
    label: "de histórico pesquisável, em todos os planos",
    sector: "Comércio de rua",
    media: "sector-store",
  },
  {
    value: "3 imagens",
    label: "de cada acontecimento no plano Detalhada: começo, meio e fim",
    sector: "Postos e oficinas",
    media: "sector-forecourt",
  },
  {
    value: "0 câmeras",
    label: "para comprar. O MonitorIA usa as que já estão instaladas",
    sector: "Condomínios e depósitos",
    media: "sector-warehouse",
  },
] as const;

/* ==========================================================================
   O QUE ELE ENTENDE SOZINHO
   ==========================================================================

   Seção nova. Cada item corresponde a um módulo que já existe no código e
   que não aparecia na página:

   1 → src/contracts/interaction-session.ts
   2 → src/contracts/routine-intelligence.ts
   3 → src/contracts/camera-health.ts
   4 → src/contracts/visual-state.ts
   5 → src/contracts/staff-operational-profile.ts
   6 → src/lib/event-continuity.ts e event-vehicle-continuity.ts

   São exatamente 6 para fechar a grade 3×2 do .problemGrid e casar com os
   seis passos de .stagger definidos no CSS. Não adicione um sétimo sem
   antes estender o CSS.
   ========================================================================== */

export const understands = [
  {
    title: "Atendimentos, entregas e visitas",
    text: "Em vez de registros soltos, você vê o atendimento inteiro: quem chegou, quanto tempo esperou, quem atendeu e o que passou de mão em mão.",
  },
  {
    title: "A rotina, aprendida sozinha",
    text: "Acompanhe padrões de abertura, fechamento e movimentação com base nos acontecimentos disponíveis.",
  },
  {
    title: "Saúde das câmeras",
    text: "Acompanhe possíveis problemas de imagem e disponibilidade, como escurecimento, obstrução, congelamento ou mudança de posição.",
  },
  {
    title: "Portão, porta e cofre",
    text: "Aberto, fechado e por quanto tempo ficou assim. O MonitorIA acompanha o estado das coisas, não só o movimento das pessoas.",
  },
  {
    title: "Sua equipe, sem reconhecimento facial",
    text: "Informações observáveis podem ajudar na análise de turnos, sem identificar pessoas pelo rosto.",
  },
  {
    title: "A mesma pessoa em momentos diferentes",
    text: "Identifique possíveis relações entre acontecimentos. Correspondências são probabilísticas, não identificação de pessoas ou veículos.",
  },
] as const;

/* ==========================================================================
   ASSISTENTE
   ==========================================================================
   §3.5 e §6.2. A seção passa a vender capacidade primeiro; a cota mensal
   virou nota de rodapé do cartão da direita.
   ========================================================================== */

export const assistantExamples = [
  "Teve alguma entrega ontem de manhã?",
  "O portão ficou aberto por muito tempo?",
  "Houve movimento depois do fechamento?",
  "O que aconteceu no salão durante a tarde?",
] as const;

/** Integração por MCP — src/mcp/ e app/mcp/route.ts. */
export const integration = {
  title: "Use também no ChatGPT e no Claude",
  items: [
    "Consulte os acontecimentos sem sair do assistente que você já utiliza",
    "Encontre horários e evidências disponíveis no MonitorIA",
    "Você controla e autoriza o acesso às integrações",
  ],
} as const;

export const assistantFree = [
  "Abrir um acontecimento",
  "Pesquisar por texto",
  "Aplicar filtros",
  "Ver gráficos",
  "Exportar",
  "Resposta que falhou",
  "Cancelar antes de concluir",
] as const;

export const faq = [
  {
    q: "Funciona com a minha câmera?",
    a: `${compatibility.short} ${compatibility.exception} ${compatibility.invite}`,
  },
  {
    q: "O vídeo vai para a nuvem?",
    a: "Não. O vídeo inteiro permanece no seu DVR, NVR, câmera ou computador. O MonitorIA envia para análise apenas as imagens escolhidas de cada acontecimento.",
  },
  {
    q: "Tem reconhecimento facial?",
    a: "Não. O MonitorIA descreve o que aparece na cena, não identifica quem é. Também não faz leitura de placas. É uma decisão de projeto, não algo em desenvolvimento.",
  },
  {
    q: "Em quais sistemas o programa roda?",
    a: "Windows e Linux. Mac ainda não.",
  },
  {
    q: "Como é o pagamento?",
    a: "A cobrança é por fatura, em ciclos de 30 dias. O método aparece conforme habilitação do checkout; não há cobrança recorrente automática no cartão.",
  },
  {
    q: "Posso integrar os acontecimentos ao meu PDV?",
    a: "Integrações com sistemas de vendas são avaliadas e homologadas por operação. Ainda não são padrão em todos os planos; converse com a equipe para verificar seu sistema.",
  },
  {
    q: "Consigo pesquisar acontecimentos anteriores à instalação?",
    a: "Não. O MonitorIA registra acontecimentos a partir da ativação. Resultados de IA podem conter erros: confira as evidências e a gravação original para decisões importantes.",
  },
  {
    q: "Existe mensalidade além das câmeras?",
    a: "Não. Não há mensalidade por conta, por empresa nem por local. A cobrança é somente por câmera ativa.",
  },
  {
    q: "O que acontece se eu passar das 90 perguntas do Assistente?",
    a: "Primeiro são usadas as 90 perguntas incluídas no mês; depois, qualquer saldo extra que você tenha contratado. Sem saldo, a Pesquisa IA oferece um pacote adicional, sem cobrança automática. Abrir acontecimentos, pesquisar por texto, aplicar filtros, ver gráficos, exportar, respostas que falharam e perguntas canceladas antes de concluir não consomem a franquia.",
  },
] as const;

// Respostas compartilhadas entre FAQ visual e dados estruturados. A flag é
// consultada no servidor; cartão só é divulgado quando o checkout está ativo.
export function landingFaqForCheckout(cardEnabled: boolean) {
  return faq.map((item) => ({
    ...item,
    a: item.q === "Como é o pagamento?"
      ? cardEnabled
        ? "Pix ou cartão de crédito conforme as opções liberadas no checkout InfinitePay. O pagamento é por fatura; não existe cobrança automática no cartão."
        : "O pagamento disponível é Pix, por fatura, sem cobrança automática. Não precisa de cartão para testar."
      : item.a,
  }));
}
