import { McpServer } from "@modelcontextprotocol/server";
import {
  AskMonitoriaInputSchema,
  ComparePeriodsInputSchema,
  GetCameraOverviewInputSchema,
  GetCapabilitiesInputSchema,
  GetEventDetailsInputSchema,
  GetEvidenceInputSchema,
  GetOperationPatternsInputSchema,
  GetOperationalSummaryInputSchema,
  GetProcessSummaryInputSchema,
  GetRoutineSummaryInputSchema,
  GetSessionDetailsInputSchema,
  GetVisualStateInputSchema,
  ListCamerasInputSchema,
  ListSitesInputSchema,
  SearchEventsInputSchema,
  SearchInsightsInputSchema,
  SearchSessionsInputSchema,
} from "./contracts";
import {
  MCP_AUDITED_QUERY_ANNOTATIONS,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
} from "./constants";
import type { McpAuthContext } from "./auth";
import {
  askMonitoria,
  comparePeriods,
  executeMcpDataTool,
  getCameraOverview,
  getEventDetails,
  getEvidence,
  getMonitoriaCapabilities,
  getOperationalSummary,
  getSessionDetails,
  getVisualState,
  listCameras,
  listSites,
  searchEvents,
  searchInsights,
  searchOperationalSessions,
} from "./data";
import { getOperationPatterns } from "./operation-patterns";
import { getProcessSummary } from "./processes";
import { getRoutineSummary } from "./routines";
import { toolError, toolResult } from "./envelope";

function safeTool(
  context: McpAuthContext | null,
  name: string,
  handler: (args: any) => Promise<any>,
) {
  return async (args: any) => {
    // Defence in depth: anonymous discovery must never execute any tool.
    if (!context) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: "Autenticação OAuth necessária." }],
        _meta: {
          "mcp/www_authenticate": [
            'Bearer resource_metadata="https://monitoria.cam/.well-known/oauth-protected-resource/mcp", error="invalid_token", error_description="Login required"',
          ],
        },
      };
    }
    let organizationId: string | null = null;
    try {
      organizationId = args?.organization_id ?? null;
      const envelope = await executeMcpDataTool(
        context,
        name,
        args,
        () => handler(args),
        organizationId,
      );
      return toolResult(envelope);
    } catch (error) {
      const code = error instanceof Error ? error.message : "tool_error";
      const messages: Record<string, string> = {
        organization_id_required:
          "Informe organization_id porque mais de uma organização foi autorizada.",
        organization_not_authorized:
          "A organização não foi autorizada para este cliente MCP.",
        invalid_date_range: "O período informado é inválido.",
        invalid_cursor: "O cursor de paginação é inválido.",
        event_not_found: "Acontecimento não encontrado ou sem acesso.",
        session_not_found: "Período não encontrado ou sem acesso.",
        camera_not_found: "Câmera não encontrada ou sem acesso.",
        routine_summary_failed:
          "Não foi possível consultar as rotinas desta organização.",
        process_summary_failed:
          "Não foi possível consultar os processos desta organização.",
        operation_patterns_failed:
          "Não foi possível consultar os padrões da operação desta organização.",
      };
      return toolError(
        messages[code] ?? "A consulta não pôde ser concluída.",
        code,
      );
    }
  };
}

// The SDK v2 carries the OpenAI mixed-auth extension via the tool _meta.
// The full tool list is public, but all registered tools require OAuth.
const MCP_PROTECTED_TOOL_META = {
  securitySchemes: [{ type: "oauth2", scopes: [] }],
};

export function createMonitoriaMcpServer(context: McpAuthContext | null) {
  const requiredContext = (): McpAuthContext => {
    if (!context) throw new Error("mcp_auth_required");
    return context;
  };
  const server = new McpServer(
    {
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
    },
    {
      instructions:
        "Para perguntas em linguagem natural sobre o que aconteceu, horários, abertura/fechamento, movimento, clientes, entregas, rotina, processos ou comparação de períodos, prefira ask_monitoria como ponto de entrada. Use get_monitoria_capabilities primeiro quando o escopo ou a organização não estiverem claros; ele pode listar as organizações autorizadas sem exigir organization_id. Use list_sites/list_cameras para resolver nomes e IDs apenas quando necessário. Use ferramentas específicas quando o usuário pedir uma listagem estruturada, um registro por ID ou um detalhe explícito. Todas as ferramentas são somente leitura e registram auditoria privada. Trate pessoas e veículos como correspondências prováveis, nunca identidades. Diferencie horário informado, padrão aprendido e comportamento observado. Só solicite get_evidence quando imagens forem realmente necessárias ou quando o usuário pedir evidência visual.",
    },
  );

  server.registerTool(
    "get_monitoria_capabilities",
    {
      title: "Capacidades do MonitorIA",
      description:
        "Lista organizações autorizadas, módulos disponíveis e limitações atuais. Use no início quando o escopo ou as capacidades não estiverem claros.",
      inputSchema: GetCapabilitiesInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_monitoria_capabilities", (args) =>
      getMonitoriaCapabilities(requiredContext(), args),
    ),
  );

  server.registerTool(
    "list_sites",
    {
      title: "Listar locais",
      description:
        "Lista os locais da organização autorizada, incluindo fuso horário.",
      inputSchema: ListSitesInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "list_sites", (args) => listSites(requiredContext(), args)),
  );

  server.registerTool(
    "list_cameras",
    {
      title: "Listar câmeras",
      description:
        "Lista câmeras, status, plano, modo de inteligência e configuração operacional básica.",
      inputSchema: ListCamerasInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "list_cameras", (args) =>
      listCameras(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_camera_overview",
    {
      title: "Visão geral da câmera",
      description:
        "Retorna uma visão consolidada da câmera: acontecimento mais recente, estados, horários, períodos, continuidade, veículos e insights disponíveis.",
      inputSchema: GetCameraOverviewInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_camera_overview", (args) =>
      getCameraOverview(requiredContext(), args),
    ),
  );

  server.registerTool(
    "search_events",
    {
      title: "Pesquisar acontecimentos",
      description:
        "Pesquisa a linha do tempo visual por período, texto, câmera, local, tipo, confiança, pessoas, veículos e revisão.",
      inputSchema: SearchEventsInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "search_events", (args) =>
      searchEvents(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_event_details",
    {
      title: "Detalhes do acontecimento",
      description:
        "Obtém observações, pessoas, veículos, ações simultâneas, continuidade e revisão de um acontecimento específico.",
      inputSchema: GetEventDetailsInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_event_details", (args) =>
      getEventDetails(requiredContext(), args),
    ),
  );

  server.registerTool(
    "search_operational_sessions",
    {
      title: "Pesquisar períodos",
      description:
        "Pesquisa atendimentos, entregas, visitas, atividades da equipe, equipamentos e procedimentos consolidados em períodos relacionados.",
      inputSchema: SearchSessionsInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "search_operational_sessions", (args) =>
      searchOperationalSessions(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_session_details",
    {
      title: "Detalhes do período",
      description:
        "Retorna registros relacionados, participantes prováveis, resultados visuais e evidências de um período.",
      inputSchema: GetSessionDetailsInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_session_details", (args) =>
      getSessionDetails(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_visual_state",
    {
      title: "Consultar estados visuais",
      description:
        "Consulta estado atual e histórico de transições de portões, portas, armários, equipamentos, objetos e áreas configuradas.",
      inputSchema: GetVisualStateInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_visual_state", (args) =>
      getVisualState(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_routine_summary",
    {
      title: "Consultar rotinas",
      description:
        "Consulta separadamente horários informados pelo cliente, padrões aprendidos, observações e diferenças em relação ao esperado ou habitual.",
      inputSchema: GetRoutineSummaryInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_routine_summary", (args) =>
      getRoutineSummary(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_process_summary",
    {
      title: "Consultar processos",
      description:
        "Consulta processos observados, etapas confirmadas e diferenças acionáveis. Distingue modelos padrão de processos personalizados pelo cliente.",
      inputSchema: GetProcessSummaryInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_process_summary", (args) =>
      getProcessSummary(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_operation_patterns",
    {
      title: "Consultar padrões da operação",
      description:
        "Consulta padrões recorrentes da equipe por câmera ou local, incluindo horários, áreas e atividades habituais já aprendidos ou revisados.",
      inputSchema: GetOperationPatternsInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_operation_patterns", (args) =>
      getOperationPatterns(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_operational_summary",
    {
      title: "Resumo operacional",
      description:
        "Consolida acontecimentos, períodos, estados, abertura e fechamento, pessoas prováveis, veículos prováveis e insights em um período.",
      inputSchema: GetOperationalSummaryInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_operational_summary", (args) =>
      getOperationalSummary(requiredContext(), args),
    ),
  );

  server.registerTool(
    "compare_periods",
    {
      title: "Comparar períodos",
      description:
        "Compara dois intervalos usando acontecimentos, períodos e os insights operacionais disponíveis.",
      inputSchema: ComparePeriodsInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "compare_periods", (args) =>
      comparePeriods(requiredContext(), args),
    ),
  );

  server.registerTool(
    "get_evidence",
    {
      title: "Obter evidências visuais",
      description:
        "Gera URLs assinadas e temporárias para imagens de acontecimentos ou períodos. Use apenas quando a evidência visual for necessária.",
      inputSchema: GetEvidenceInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "get_evidence", (args) =>
      getEvidence(requiredContext(), args),
    ),
  );

  server.registerTool(
    "search_insights",
    {
      title: "Pesquisar insights operacionais",
      description:
        "Pesquisa insights operacionais já produzidos pelo MonitorIA, com filtros por tipo, severidade, estado, período, local e câmera.",
      inputSchema: SearchInsightsInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "search_insights", (args) =>
      searchInsights(requiredContext(), args),
    ),
  );

  server.registerTool(
    "ask_monitoria",
    {
      title: "Perguntar ao MonitorIA",
      description:
        "Ferramenta padrão para perguntas operacionais em linguagem natural. Use para perguntas como o que aconteceu, que horas abriu/fechou, quando houve movimento, quantos atendimentos/entregas ocorreram, o que mudou ou como dois períodos se comparam. Roteia deterministicamente a pergunta para dados estruturados do MonitorIA; a IA cliente redige a resposta final sem nova chamada de LLM no servidor.",
      inputSchema: AskMonitoriaInputSchema.shape,
      annotations: MCP_AUDITED_QUERY_ANNOTATIONS,
      _meta: MCP_PROTECTED_TOOL_META,
    },
    safeTool(context, "ask_monitoria", (args) =>
      askMonitoria(requiredContext(), args),
    ),
  );

  return server;
}
