# Mudanças de backend propostas (não implementadas)

Propostas para decisão do responsável. Nenhuma foi implementada nesta branch. Valem para **todos** os clientes MCP pelo mesmo servidor, sem distinguir plataforma por User-Agent, cabeçalho ou nome de cliente. Migrations seguem AGENTS.md §6 (nunca alterar antigas; aplicar só com pedido explícito) e §10 (revisão cruzada em auth/RLS/migrations).

## B1 — Perfil de dados por concessão (agregado por padrão para novas conexões) · **P0 para Claude · decisão do responsável**

**Causa:** ferramentas devolvem descrições individuais, continuidade provável de pessoas, padrões nominais da equipe e imagens de pessoas que não consentiram (`../claude/POLICY-COMPLIANCE.md` §3–4). A Usage Policy permite análise agregada e rastreamento consentido, não rastreamento apenas sinalizado.

**Proposta:**

1. Migration aditiva: `mcp_oauth_grants.data_profile text not null default 'detailed' check (data_profile in ('aggregated','detailed'))`, `people_notice_attested_at timestamptz`, `people_notice_attested_by uuid`. Default `'detailed'` preserva todas as concessões existentes (11 clientes ativos) — sem regressão. A tela de consentimento grava `'aggregated'` para novas concessões, salvo escolha explícita.
2. `'detailed'` só pode ser gravado por `owner`/`admin` da organização com atestação no momento (checkbox): “Declaro que as pessoas nas áreas monitoradas desta organização foram informadas (sinalização e comunicado à equipe) e que, quando exigido por lei, houve consentimento.” Registrar em `audit_logs`. Retirar a atestação rebaixa para `'aggregated'`.
3. `src/mcp/auth.ts`: carregar `data_profile` por organização no `McpAuthContext` (já lê `mcp_oauth_grants`).
4. Aplicar no servidor, por organização resolvida (`src/mcp/data.ts`, `operation-patterns.ts`), quando `aggregated`:
   - `get_event_details`: omitir `people`, `vehicles` (manter contagens), `observations` com descrições de pessoas; nunca `include_evidence`.
   - `search_events`: manter tipo, horário, câmera e contagens. `headline`/`summary` são texto livre gerado pela análise e podem descrever aparência; no perfil agregado devem ser omitidos ou substituídos por um rótulo do tipo de acontecimento. A pesquisa `query` continua sobre o texto completo no banco, mas só devolve campos agregados. **Decisão de produto pendente** (impacta utilidade das respostas).
   - `search_operational_sessions` / `get_session_details`: omitir participantes prováveis.
   - `get_operation_patterns`: erro `people_data_not_enabled` com mensagem útil.
   - `get_evidence`: erro `people_data_not_enabled`.
   - `ask_monitoria`: intenção `person_continuity` → resumo agregado (contagens) sem continuidade individual; `get_operational_summary`/`get_camera_overview`/`compare_periods`: ignorar `people`/`continuity` de `include`, mantendo contagens.
   - Classificação “provável criança/adulto” fora do perfil agregado.
5. `get_monitoria_capabilities`: expor `data_profile` por organização, para o modelo cliente explicar limitações.
6. Ferramentas, nomes, schemas de entrada e annotations **não mudam** (evita rescan disruptivo na OpenAI e mantém a listagem coerente).

**Testes:** unitários por ferramenta nos dois perfis; concessão antiga continua `detailed` e idêntica (snapshot); atestação ausente impede `detailed`; membro sem papel admin não atesta; revogação/rebaixamento efetivos na requisição seguinte; isolamento entre organizações com perfis diferentes na mesma concessão; RLS inalterada; `tools/list` idêntico.

**Risco:** médio (auth + migration). Exige revisão independente.

## B2 — Minimização em `get_event_details` · **P1 (ambos)**

**Arquivo:** `src/mcp/data.ts` (`getEventDetails`: `.from("event_people").select("*")`, idem `event_vehicles`).
**Problema:** retorna colunas internas (`local_track_id`, `model_role`, `operational_role_reason`, `organization_id`, IDs) não necessárias à pergunta; a OpenAI rejeita identificadores internos e dados não declarados.
**Solução:** lista explícita de colunas (`confidence`, `operational_role`, `role_confidence`, `zone_ids`, `engaged_at_counter`, descritores de aparência somente no perfil `detailed`). Atualizar a política (F3) para as categorias mantidas.
**Teste:** snapshot das chaves retornadas; regressão do Assistente/painel (não usam esta função).

## B3 — Orientação para nomes de padrões da equipe · **P2**

`app/dashboard/operational-profiles/page.tsx` aceita “Nome do padrão” livre (pode ser o nome de um funcionário, devolvido por `get_operation_patterns` como `name`). Propor dica “Use a função ou turno (ex.: Caixa manhã), não o nome da pessoa”. Sem migração de dados existentes (2 perfis ativos em produção).

## B4 — Eficiência de tokens · **P2 (opcional)**

`src/mcp/envelope.ts` envia o envelope completo em `content[0].text` e em `structuredContent`. Proposta compatível: declarar `outputSchema` do envelope e reduzir `content` a um resumo curto quando o cliente suporta `structuredContent`. Risco: clientes que só leem `content`; medir antes. Não fazer junto com B1.

## B5 — Ajustes menores · **P3**

- `src/mcp/server.ts` `safeTool`: usar `protectedResourceMetadataUrl` em vez da URL fixa.
- `src/mcp/data.ts` `getEvidence`: trocar `signedError.message` por código estável (`evidence_unavailable`).
