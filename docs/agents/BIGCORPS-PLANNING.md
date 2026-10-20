# Protocolo BigCorps de planejamento e decisões — piloto MonitorIA

**Status:** piloto de uso por agentes; não é um novo contrato do produto nem uma autorização de publicação.

## Para que serve

Reduzir requisitos ambíguos, decisões perdidas entre conversas e regressões de integrações. Duas skills locais, compatíveis com a estrutura já usada pelo Codex, ficam em:

- `.agents/skills/grill-me/SKILL.md`: alinhar uma ideia sem produzir documentos desnecessários.
- `.agents/skills/grill-with-docs/SKILL.md`: a mesma revisão, com glossário de domínio e ADR quando justificado.

Referência de concepção: [Matt Pocock / skills](https://github.com/mattpocock/skills), licenciado sob MIT. Os textos locais são adaptações e **não** dependem de plugins, do Claude Code ou da skill `setup-matt-pocock-skills`.

## Fontes e precedência

Prioridade: (1) código, testes e migrations atuais da `main`; (2) `AGENTS.md`; (3) `README-CONTINUIDADE.md`; (4) `docs/PRODUCT-CONTRACT.md`; (5) `README.md`; (6) documentação operacional ativa; (7) histórico do Git.

`GLOSSARY.md` e `docs/adr/`, se existirem, explicam termos e porquês, mas **nunca** sobrepõem as fontes canônicas nem atualizam o estado de produção por suposição. Esta ordem reproduz a precedência de `AGENTS.md`; qualquer conflito deve ser resolvido por investigação do estado atual. Verifique o estado efetivo a cada tarefa. Documentos antigos podem estar desatualizados: se disserem Agent 1.0.3, mas a versão tiver mudado no código aprovado, não retorne automaticamente a 1.0.3.

## Quando usar

| Tipo de mudança | Ação |
| --- | --- |
| Texto, CSS ou ajuste pequeno e reversível | Sem entrevistas; seguir as instruções já aprovadas e fazer validação proporcional |
| Feature ou integração média | `grill-me` curto apenas para decisões abertas e riscos não óbvios |
| Dados sensíveis, auth/RLS, pagamentos, câmeras, Agent, grande refactor ou contrato externo | `grill-with-docs`, cenários de falha, teste em fronteiras públicas e revisão independente |
| Pedido para somente analisar/estudar | Entregar análise; não presumir autorização para implementar |

**Perguntas:** pergunte somente sobre decisões que realmente pertencem ao responsável; apresente recomendação fundamentada e aceite o "sim" para a proposta. Não use perguntas para substituir busca no código, GitHub ou testes. Questões independentes podem vir juntas; dependentes ficam para a rodada seguinte. Decisões já explícitas não voltam à pauta sem nova evidência.

## Checklist antes de implementar

1. Confirmar branch, HEAD atual da `main` e arquivos canônicos; preservar mudanças concorrentes. Implementar mudança média/grande em branch própria. Sem merge na `main` sem autorização explícita.
2. Delimitar comportamento atual, novo comportamento, quem **não** deverá ser afetado e critérios de aceite observáveis.
3. Mapear interfaces afetadas; separar eventos de câmera de vendas/PDV, filas, Avisos, autenticação, billing e resultados de Pesquisa IA quando fizer sentido.
4. Para cada interface **tocada**, escolher testes de regressão e de falha: duplicidade, ordenação/atraso, idempotência, autorização/organização, indisponibilidade, retentativa e cenário sem a integração.
5. Validar ausência de vazamento de credenciais, imagens e dados privados, isolamento Standard/VIP e limites do Agent. Nunca prometer identificação biométrica ou resultados perfeitos de IA.
6. Definir rollout/rollback seguro quando houver mudança executável; registrar impacto de custos e ações que exigem aprovação.
7. Encerrar com branch, commit, diff, testes realmente executados, riscos e status de aprovação. **Não dizer que foi testado se a validação foi apenas estática.**

## Documentação que sobrevive às conversas

- `GLOSSARY.md`: apenas termos de negócio confirmados. Criar quando for necessário, nunca preencher com conjecturas.
- `docs/adr/`: decisões arquiteturais realmente duráveis; formato sugerido: Contexto, Alternativas, Decisão, Consequências, Riscos, Evidências e Status.
- Especificações temporárias devem ficar na branch de trabalho ou no tracker apropriado, sem multiplicar arquivos canônicos na raiz.
- Discordância entre registro e código deve ser investigada; jamais corrigir produto automaticamente para satisfazer documento antigo.

## Limites operacionais

Skills orientam análise e comunicação; **não são ferramentas de segurança infalíveis nem hooks obrigatórios de execução**. Sem permissão explícita, nada de migration, atualização ou exclusão em produção, deploy, mudanças de domínio/billing, teste pago, mensagens reais, release nativa, merge ou push. Seguir as regras completas em `AGENTS.md`, inclusive proteção do Agent e revisão independente quando necessário.

**Teste do piloto:** executar uma sessão de análise sobre uma tarefa futura sem modificar runtime; avaliar se apontou riscos úteis sem repetir perguntas e se citou fontes corretas. Só depois considerar replicar este protocolo aos outros repositórios BigCorps.
