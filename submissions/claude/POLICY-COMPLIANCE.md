# Conformidade com as políticas da Anthropic — MonitorIA MCP

Data: 16/12/2026 · Base: `main` @ `827666a4` · Submissão: “MonitorIA”, BigCorps, servidor MCP, **Alterações solicitadas** (decisão automática), não publicada.

Feedback recebido: *“Watches or records someone else; nothing says they are told.”*

## 1. Políticas aplicáveis (consultadas em 16/12/2026)

| Fonte | Trecho relevante |
|---|---|
| [Usage Policy](https://www.anthropic.com/legal/aup) (vigente desde 08/12/2026), “Do Not Use for Surveillance…” | Proíbe rastrear uma pessoa ou seus bens **sem o consentimento dela**, monitorando localização, biometria, movimentos, comunicações ou associações, **em tempo real ou por análise de dados coletados anteriormente**; proíbe reconhecimento facial, categorização biométrica, reconhecimento de emoções e pontuação social sem aviso/consentimento. Exceções: análise/rastreamento com o qual as pessoas concordaram (ex.: prevenção a fraude) e **análise agregada ou anonimizada**. |
| [Anúncio da atualização 2026](https://www.anthropic.com/news/2026-usage-policy-update) | Torna explícito que rastrear pessoas sem consentimento é proibido também por dados históricos. Não trata especificamente de monitoramento de funcionários. |
| Usage Policy, High-risk use cases — Employment | Avaliar desempenho ou comportamento de trabalhador (inclusive disciplina ou desligamento) exige revisão humana qualificada e informar a pessoa que IA foi usada. |
| [Software Directory Policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) | Software não pode violar a Usage Policy; deve priorizar a privacidade do usuário **e de terceiros**; minimização; política de privacidade; suporte verificado; documentação; conta de teste; ≥ 3 exemplos; erros úteis; eficiência de tokens; OAuth 2.0; annotations `title`/`readOnlyHint`/`destructiveHint`. |
| [Review criteria](https://claude.com/docs/connectors/building/review-criteria.md) e [Submission](https://claude.com/docs/connectors/building/submission.md) | Descrições precisas e sem instruções de comportamento; respostas proporcionais; não coletar dados de conversa; listagem (nome ≤ 100, one-liner ≤ 200, descrição ≤ 2000); 7 declarações de conformidade. |

**Conclusão de leitura:** um aviso (placa “Ambiente monitorado”) **não é** o mesmo que consentimento. A Usage Policy permite a análise **agregada/anonimizada** e o rastreamento **consentido**; ela não cria uma exceção para rastreamento individual apenas sinalizado.

## 2. O que existe de fato na `main` (cinco níveis distintos)

| Nível | Existe? | Evidência |
|---|---|---|
| Obrigação contratual do cliente | **Sim** | `app/termos/page.tsx` §5–6 (avisos de monitoramento e bases legais são do cliente; proibido monitorar sem base legal, perseguição, identificação biométrica); `app/integrations/monitoria-mcp/terms/page.tsx` §4, §7; política MCP §10 |
| Material de apoio | **Sim, opcional** | `/aviso-de-monitoramento` (modelo de placa); kit LGPD em `/dashboard/entregas` (`src/customer-service/policy.ts`: comunicado à equipe, sinalização, texto para assembleia), atrás de `MONITORIA_CUSTOMER_SERVICE_ENABLED` |
| Confirmação registrada pelo cliente | **Parcial** | `customer_service_installations.privacy_details` guarda os campos do kit. Produção: **1 de 63 organizações** preencheu. Não há declaração (“atesto que informei as pessoas”) nem vínculo com a conexão MCP |
| Evidência de comunicação efetiva às pessoas | **Não** | Nenhum registro de que placas/comunicados foram afixados ou entregues |
| Consentimento válido, quando exigido | **Não** | Nenhum fluxo coleta consentimento de clientes, visitantes ou funcionários filmados; a MonitorIA não tem relação com essas pessoas |

Portanto não é possível afirmar à Anthropic que “as pessoas são informadas” — somente que o cliente é contratualmente obrigado a informá-las e recebe modelos para isso.

## 3. Ferramentas que envolvem pessoas

| Ferramenta | Dado sobre pessoas que pode retornar | Classe de risco |
|---|---|---|
| `search_events` | Descrição textual, contagens prováveis (`people_count`, `probable_people_count`), filtro `has_people`, pesquisa por texto livre (ex.: cor de roupa) | Médio — pesquisa por aparência permite localizar aparições prováveis de alguém |
| `get_event_details` | `event_people` completo: descritores de aparência (roupa, cabelo, barba, óculos, silhueta, acessórios, objetos carregados), papel provável (funcionário/cliente/entregador/visitante), zona, `local_track_id`, continuidade; classificação ampla “provável criança/adulto” quando o recurso experimental está ativo | **Alto** — descrição individual de terceiros |
| `search_operational_sessions` / `get_session_details` | “Participantes prováveis” de atendimentos, entregas e visitas encadeados no tempo | **Alto** — encadeia aparições de uma pessoa provável |
| `get_operation_patterns` | Padrões da equipe aprovados pelo administrador: **nome livre do padrão** (pode conter o nome de um funcionário), horários, zonas e atividades habituais | **Alto** — monitoramento de trabalhador identificável |
| `get_evidence` | Imagens (URL assinada, 5 min) que podem mostrar pessoas | **Alto** — imagem de terceiros entregue ao Claude |
| `ask_monitoria` | Roteia “pessoa / funcionário / visitante” para `assistant_continuity_summary` (continuidade provável de pessoas) | **Alto** |
| `get_camera_overview`, `get_operational_summary`, `compare_periods` | Incluem `continuity`/`people` por padrão (`include`) | Médio/Alto |
| `list_sites`, `list_cameras`, `get_visual_state`, `get_routine_summary`, `get_process_summary`, `search_insights`, `get_monitoria_capabilities` | Estados de portas/portões, horários, processos, saúde das câmeras, contagens agregadas | Baixo — operacional/agregado |

Mitigações reais existentes: sem reconhecimento facial, sem embedding biométrico, sem nome/CPF de pessoas filmadas, sem leitura de placas; continuidade descrita como probabilística e de curta duração por câmera; somente leitura; OAuth por organização com consentimento; auditoria com hash; evidência só sob pedido; instruções do servidor (“Trate pessoas e veículos como correspondências prováveis, nunca identidades”) e limitações (“Não inferir crime, intenção ou identidade”) em cada resposta.

## 4. Matriz de conformidade

| Requisito da Anthropic | Evidência na main | Recurso afetado | Situação atual | Risco identificado | Correção de submissão | Mudança funcional eventual | Teste de aceitação | Status |
|---|---|---|---|---|---|---|---|---|
| AUP: não rastrear pessoa sem consentimento (tempo real ou histórico) | Sem biometria/identidade; continuidade curta e probabilística; termos proíbem perseguição | `get_event_details`, sessões, continuidade em `ask_monitoria`/`get_operational_summary`/`get_camera_overview`, `search_events` por aparência | Clientes e visitantes **não consentem**; só são (eventualmente) avisados | Revisor pode enquadrar a continuidade por aparência e as sessões como rastreamento de movimentos sem consentimento | Listagem declara a capacidade, os limites e a obrigação do operador; não omitir | **B1**: perfil de dados “operacional/agregado” para concessões sem atestação, excluindo descritores individuais e continuidade de pessoas | Com concessão no perfil agregado, nenhuma resposta contém `appearance`, `local_track_id`, continuidade de pessoa ou imagens; contagens agregadas continuam | **Não atendido** (sem B1) |
| AUP: exceção para análise agregada/anonimizada | Contagens, horários, estados, processos, saúde | Ferramentas de risco baixo | Disponível, mas misturada com dados individuais | — | Descrever o valor agregado como uso principal | B1 torna o agregado o padrão verificável | Perguntas do TEST-CASES respondidas sem dados individuais | **Parcial** |
| AUP: sem reconhecimento facial / categorização biométrica / emoções | Ausentes por desenho; comentários das migrations; política MCP §5 | — | Cumprido | Classificação “provável criança/adulto” pode ser lida como categorização por idade | Declarar explicitamente que não há identificação, idade exata nem emoção | Excluir a classificação etária do perfil agregado (B1) | Busca por `child`/`criança` nas respostas do perfil agregado retorna vazio | **Atendido** (idade: parcial) |
| AUP high-risk Employment: revisão humana + informar o trabalhador | Termos: resultados exigem revisão humana; kit com comunicado à equipe (opcional) | `get_operation_patterns`, papéis prováveis staff | Revisão humana só como recomendação; comunicado não comprovado | Uso para avaliar/disciplinar funcionário | Listagem proíbe decisão disciplinar automatizada e exige revisão humana | B1: padrões da equipe só com atestação de comunicação à equipe; B3: orientar nomes de padrão por função, não por pessoa | Sem atestação, `get_operation_patterns` retorna `people_data_not_enabled` | **Parcial** |
| Directory Policy 1(D): privacidade de terceiros | Política MCP, isolamento, URLs temporárias | `get_evidence`, `get_event_details` | Dados de terceiros chegam ao Claude quando pedidos | Imagens e descrições de pessoas sem relação com o usuário | Avisos na listagem e na página pública | B1 + B2 | Ver casos de TEST-CASES §3 | **Parcial** |
| Transparência às pessoas filmadas (feedback do revisor) | Obrigação contratual + modelos opcionais | Toda a integração | Sem confirmação registrada (1/63) nem evidência | Revisor manteve “nothing says they are told” | Listagem e página MCP dizem quem informa, como e onde estão os modelos | B1: atestação do administrador antes de liberar dados individuais via MCP | Conexão de org sem atestação: só perfil agregado | **Parcial** (texto) / **Não atendido** (controle) |
| Directory Policy 1(E): minimização | Hash de argumentos; limites; sem histórico de conversa | `get_event_details` `select *` | Campos internos expostos | — | — | B2: lista explícita de colunas | Snapshot do contrato sem `local_track_id`, IDs internos de modelo | **Parcial** |
| 1(F)/(G): não ler memória/chat; não perfilar por conversa | `privacy` §3; auditoria sem texto integral | — | Cumprido | — | — | — | Revisão de código | **Atendido** |
| §2: descrições precisas, sem instruções ocultas | `server.ts` (PT-BR, legíveis) | Todas | Instruções orientam só o uso das próprias ferramentas | Frase “prefira ask_monitoria” pode ser lida como instrução de comportamento | — | Opcional: mover a orientação para as descrições | `tools/list` revisado | **Atendido** |
| §3: política de privacidade | `/integrations/monitoria-mcp/privacy` | — | Cita ChatGPT/OpenAI e Claude/Anthropic; declara descritores visuais, papéis prováveis, padrões da equipe e faixa etária probabilística (F3 publicado em `ade25e4`) | — | — | — | Conferido em produção em 16/12/2026 | **Atendido** |
| §3: suporte verificado | `/integrations/monitoria-mcp/support` | — | Canais oficiais, revogação e alerta de segredos (F1 publicado em `ade25e4`) | — | — | — | Probe OK em 16/12/2026 | **Atendido** |
| §3: documentação | Página MCP, privacidade, termos | — | Cita Claude; seção “Pessoas nas imagens e privacidade”; termos com usos proibidos (F2/F5 publicados) | — | — | — | Probe OK em 16/12/2026 | **Atendido** |
| §3: conta de teste com dados de exemplo | Organização de demonstração com dados fictícios já existe (enviada à OpenAI na submissão inicial, segundo o responsável) | — | Disponível; credenciais fora do repositório | — | Entregar por e-mail somente quando a Anthropic pedir (revisão Verified) | — | Login sem MFA, dados fictícios, sem imagens reais de terceiros | **Atendido** (confirmar validade antes) |
| §3: ≥ 3 exemplos | `TEST-CASES.md` | — | Preparado | — | LISTING §6 | — | Executar no Claude | **Atendido** (pendente execução real) |
| §5: erros úteis | `safeTool` mensagens específicas | Todas | Cumprido (exceto T4) | — | — | B5 | Erros por código | **Atendido** |
| §5: tokens proporcionais | Limites e `include` | Todas | Envelope duplicado em texto e `structuredContent` | Consumo 2× | — | B4 opcional | Medir tamanho antes/depois | **Parcial** |
| §5: OAuth 2.0, Streamable HTTP, nomes ≤ 64, annotations | Probe ao vivo | Todas | Cumprido | — | — | — | Probe | **Atendido** |

## 5. Avaliação

1. A parte **operacional e agregada** da MonitorIA (horários, portas/portões, processos, saúde das câmeras, contagens) é compatível com a política e é o caso de uso principal a oferecer no Claude.
2. A parte **individual** (descritores de aparência, continuidade de pessoas, participantes de períodos, padrões nominais da equipe, imagens) analisa dados coletados anteriormente sobre pessoas que **não consentiram**. Pela leitura atual da Usage Policy, isso tende a ser enquadrado como rastreamento sem consentimento, e não pode ser resolvido apenas com texto de listagem.
3. Reescrever a listagem resolve a ausência de transparência apontada pelo revisor, mas **não** muda a operação real. Reenviar só com texto, mantendo as ferramentas individuais sem controle, seria arriscado e não atende o pedido de não contornar a restrição com palavras.

## 6. Opções legítimas (decisão do responsável)

| Opção | Descrição | Efeito no OpenAI | Recomendação |
|---|---|---|---|
| A. Perfil de dados por concessão (B1) | Na tela de consentimento, o administrador escolhe “Operacional (agregado)” ou “Detalhado”; “Detalhado” só fica disponível com atestação registrada de que as pessoas foram informadas e de que há base legal/consentimento quando exigido. Concessões existentes continuam como estão. Mesmo servidor, mesmo endpoint, verificável no token/concessão | Nenhuma mudança para concessões já existentes; novas conexões passam a escolher o perfil (vale para qualquer cliente, sem identificar a plataforma) | **Recomendada** antes do reenvio |
| B. Reenvio só de texto + pedido de esclarecimento | Atualizar a listagem e perguntar à Anthropic se o escopo individual com aviso é aceitável | Nenhum | Aceitável como passo imediato, **sem** declarar que o problema foi resolvido (`REVIEW-RESPONSE.md` §B) |
| C. Recurso (appeal) | Contestar a decisão | Nenhum | Não recomendado antes de A ou B |

### Decisão registrada em 16/12/2026

O responsável informou que o programa de LGPD da MonitorIA está ajustado e que não há reconhecimento facial, e não pretende implementar B1 agora. Caminho adotado: **Opção B** — atualizar a listagem e enviar o pedido de esclarecimento (`REVIEW-RESPONSE.md` §B).

Por que isso não encerra a questão: a conformidade com a LGPD e a ausência de reconhecimento facial já constam da matriz (linhas “sem reconhecimento facial” = atendido). O ponto do revisor é outro: a Usage Policy proíbe rastrear pessoas **sem o consentimento delas**, mesmo por aparência e mesmo com aviso, e a LGPD admite bases legais diferentes do consentimento (ex.: legítimo interesse) que não satisfazem essa regra. Se a Anthropic responder que o escopo individual exige consentimento, B1 (ou equivalente) volta a ser necessário. Não usar o recurso (appeal) para contornar esse ponto.

### Atualização em 16/12/2026 (após o deploy de `ade25e4`)

F1–F5 foram publicados pela PR #333 e conferidos em produção: suporte, página MCP com a seção sobre pessoas nas imagens, política com Claude/Anthropic e categorias reais, consentimento genérico e termos. O responsável confirmou que **não haverá mudanças de backend nesta etapa** (B1–B5 permanecem como especificação). As linhas de transparência pública passam a “Atendido”; as linhas que dependem de consentimento das pessoas ou de minimização técnica continuam “Parcial” até a resposta da Anthropic.

Não implementar restrição por User-Agent, cabeçalho ou nome do cliente OAuth: não é verificável nem explícito (vedado pelo pedido e pela própria revisão).
