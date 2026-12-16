# Mudanças de frontend necessárias (para o agente responsável)

> **Status em 16/12/2026:** F1–F5 implementados pela PR #333 (`f22280df`, merge `ade25e42`), publicados e conferidos em produção por leitura anônima (probe sem `[BLOCK]` e conferência de texto página a página, ver `CROSS-PLATFORM-VALIDATION.md` §2). A tela de consentimento autenticada (F4) só foi conferida no código e na mensagem pública de solicitação inválida. F6 depende de B1, que não será feito nesta etapa. As especificações abaixo ficam como registro.

Nada aqui foi alterado nesta branch. Cada item depende de aprovação do responsável. Textos em PT-BR, sempre “a MonitorIA” no feminino (AGENTS.md §8.1). Executar depois `node --import tsx --test test/mcp-*.test.ts` e a busca regressiva de gênero.

## F1 — Página de suporte com texto provisório · **P0 (bloqueia OpenAI e Claude)**

- **Arquivo:** `app/integrations/monitoria-mcp/support/page.tsx`
- **Trecho:** segundo parágrafo: “Antes da publicação, substitua este parágrafo pelo canal oficial de suporte, e-mail e prazo de atendimento da MonitorIA.” (visível em produção em 16/12/2026; nenhum contato na página).
- **Problema:** os dois diretórios exigem suporte verificado; a OpenAI exige `supportURL` funcional.
- **Texto sugerido** (valores de `src/lib/app-config.ts`, sem duplicar literais):
  > Suporte à integração da MonitorIA com aplicativos de IA (ChatGPT, Claude e outros clientes MCP).
  > E-mail: `{appConfig.legal.legalEmail}` · WhatsApp: `{appConfig.whatsappUrl}` · Segunda a sexta, das 10h às 19h (horário de Brasília). Respondemos em até 2 dias úteis.
  > Privacidade e solicitações sobre dados pessoais: `{appConfig.legal.privacyEmail}`. Segurança: `{appConfig.legal.securityEmail}`.
  > Para agilizar, informe o aplicativo de IA, horário aproximado, ferramenta usada e mensagem exibida. Não envie tokens, senhas ou links de imagens.
  > Para revogar o acesso: Perfil e empresa → Conexões MCP.
  (O prazo de resposta é sugestão; confirmar com o responsável.)
- **Impacto:** remove bloqueio das duas submissões.
- **Risco de regressão:** baixo (página estática).
- **Teste:** `python3 -I submissions/scripts/probe_mcp_public.py` → “suporte sem texto provisório” e “suporte com contato verificável” = ok; teste unitário que falhe se “substitua este parágrafo” voltar.

## F2 — Página pública do MCP sem transparência sobre pessoas monitoradas · **P0 para Claude**

- **Arquivo:** `app/integrations/monitoria-mcp/page.tsx`
- **Trecho:** após a seção `styles.grid` (cards “Somente leitura / Autorização por empresa / Evidência sob demanda”).
- **Problema:** é a URL de documentação da listagem e não diz quem informa as pessoas filmadas, nem cita o Claude no corpo (só no `metadata.description`). Origem direta do feedback “nothing says they are told”.
- **Texto sugerido — nova seção “Pessoas nas imagens”:**
  > As câmeras podem registrar funcionários, clientes e visitantes que não usam a MonitorIA. A organização que opera as câmeras é a responsável pelo tratamento: ela deve sinalizar as áreas monitoradas, informar a equipe, definir a finalidade e obter consentimento quando a lei exigir. Oferecemos um [modelo de aviso](/aviso-de-monitoramento) e, no painel, modelos de comunicado à equipe.
  > A MonitorIA não faz reconhecimento facial, identificação civil, leitura de placas nem reconhecimento de emoções. Pessoas e veículos aparecem como correspondências visuais prováveis e de curta duração, nunca como identidades.
  > É proibido usar a integração para vigilância oculta, perseguição, localizar ou rastrear uma pessoa específica, ou tomar decisões automáticas sobre trabalhadores. Os resultados são probabilísticos e devem ser revistos por uma pessoa antes de qualquer decisão relevante.
  > Quando você conecta a MonitorIA ao ChatGPT (OpenAI) ou ao Claude (Anthropic), os resultados de cada consulta são enviados a esse aplicativo para responder à conversa.
- Ajustar o lead do hero para citar “ChatGPT, Claude e outros clientes MCP”. Na lista `tools`, manter “Continuidade de pessoas e veículos” enquanto o recurso existir (não omitir capacidade real); se B1 for aprovado, acrescentar “(somente com autorização do administrador)”.
- **Impacto:** transparência pública exigida pela Anthropic; não muda funcionalidade.
- **Risco:** baixo. Não remover links do rodapé.
- **Teste:** probe → “página MCP cita Claude” e “aviso às pessoas monitoradas” = ok; teste de texto em `test/`.

## F3 — Política de privacidade MCP incompleta para Claude e para os dados reais · **P1 (ambos)**

- **Arquivo:** `app/integrations/monitoria-mcp/privacy/page.tsx`
- **Trechos e problemas:**
  1. Introdução e §6: o cliente MCP é exemplificado apenas como ChatGPT/OpenAI. Acrescentar Claude/Anthropic: “quando a conexão é feita pelo Claude, os dados retornados são entregues à Anthropic conforme os controles e políticas aplicáveis ao Claude”. **Manter** a frase atual sobre ChatGPT/OpenAI (o teste `mcp-public-privacy-review.test.ts` verifica o destinatário ChatGPT).
  2. §2 “Dados operacionais”: explicitar que podem ser retornados **descritores visuais não biométricos** (roupa, cabelo, barba, óculos, silhueta, acessórios, objetos carregados), **papel provável** (funcionário, cliente, entregador, visitante) e **padrões habituais da equipe aprovados pelo administrador, com o nome dado ao padrão**. A OpenAI rejeita dados retornados que a política não declara; a Anthropic exige transparência sobre terceiros.
  3. Nova seção “Pessoas que aparecem nas imagens”: mesmos pontos de F2 + como essas pessoas exercem direitos (pelo controlador do local; contato de privacidade da MonitorIA para encaminhamento).
  4. Atualizar “Última atualização”.
- **Impacto:** conformidade das duas listagens. **Risco:** médio (testes regex existentes dependem de frases; preservá-las).
- **Teste:** `node --import tsx --test test/mcp-public-privacy-review.test.ts` + novos asserts para “Claude”, “Anthropic”, “descritores visuais”.

## F4 — Tela de consentimento OAuth fala só em ChatGPT · **P1 (Claude)**

- **Arquivos:** `app/oauth/consent/oauth-consent-client.tsx` (“Conferindo sua solicitação para continuar no ChatGPT.”, “Volte ao ChatGPT…”), `app/oauth/consent/page.tsx` (“…a partir do ChatGPT.” em duas mensagens).
- **Problema:** usuários do Claude veem instruções do ChatGPT.
- **Texto sugerido:** “continuar no aplicativo de IA” / “Volte ao aplicativo de IA (ChatGPT, Claude ou outro)”. Na lista “O aplicativo poderá:”, acrescentar “consultar descrições prováveis de pessoas e veículos (sem identidade)”, e no aviso: “As imagens podem mostrar pessoas que não usam a MonitorIA. Confirme que sua organização informa as pessoas nas áreas monitoradas.”
- **Risco:** baixo; não tocar na lógica de `getAuthorizationDetails` (testada por `mcp-oauth-consent.test.ts`).

## F5 — Termos MCP: gênero e usos proibidos · **P2**

- **Arquivo:** `app/integrations/monitoria-mcp/terms/page.tsx` §4: “A MonitorIA MCP não deve ser **usado**” → “**usada**”. Acrescentar à lista de proibições: “vigilância oculta, localizar ou rastrear uma pessoa específica, avaliação de desempenho ou medidas disciplinares baseadas apenas nos resultados”; e em §7: “informar as pessoas nas áreas monitoradas e obter consentimento quando exigido”.
- **Fora do escopo MCP, só registro:** `app/termos/page.tsx` §1 “A MonitorIA.cam é **fornecido**” → “fornecida”.
- **Teste:** busca regressiva de gênero (AGENTS.md §8.1) + `mcp-public-privacy-review.test.ts`.

## F6 — Se B1 for aprovado · **depende de B1**

Tela de consentimento com escolha do perfil de dados e caixa de atestação (texto em `BACKEND-CHANGES-REQUIRED.md` B1); página de conexões MCP exibindo o perfil de cada concessão e permitindo rebaixar para agregado.
