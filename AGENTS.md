# AGENTS.md — regras obrigatórias do MonitorIA

Este arquivo é a primeira leitura obrigatória para qualquer agente, pessoa ou automação que altere o repositório.

## 1. Ordem das fontes de verdade

O GitHub é a fonte da verdade: antes de alterar, faça fetch, leia este arquivo e confirme a HEAD atual da `main`.

Quando houver conflito, use esta ordem:

1. código, testes e migrations atualmente no `main`;
2. `AGENTS.md`;
3. `README-CONTINUIDADE.md`;
4. `docs/PRODUCT-CONTRACT.md`;
5. `README.md`;
6. documentação operacional específica ainda mantida em `docs/`;
7. histórico do Git.

Documentos removidos ou commits antigos explicam como chegamos até aqui, mas não definem o estado atual.

## 2. Produto atual

- Produto: MonitorIA.cam.
- Domínio padrão: `https://monitoria.cam`.
- VIP: `https://vip.monitoria.cam`.
- Stack web: Next.js 16.3.8, React 19, TypeScript, Node 22.x, Supabase e Vercel.
- Slogan: importar de `src/lib/app-config.ts`; nunca duplicar texto.
- Nome e identidade: **a MonitorIA** (feminino) em toda a experiência do cliente.
- O slogan canônico é **“Sua câmera vê, a MonitorIA lembra!”**, sempre vindo de `src/lib/app-config.ts`.
- Essa escolha é deliberada e permanente; não restaurar o masculino por inferência gramatical, sem autorização expressa do responsável.

## 3. Agent congelado

O Core 1.0.3 permanece a fundação de compatibilidade. **O Agent 1.0.5 foi publicado oficialmente** na tag `agent-v1.0.5` (Windows 24/7 assinado, Store assinada, Linux x64 e ARM64), com manifesto de SHA-256 assinado Ed25519. Fonte: `docs/releases/MONITORIA-1.0.5-DISTRIBUTION.md`. A recomendação pública no painel permanece controlada por gate próprio até verificar URLs acessíveis sem autenticação.

**Não alterar `agent/**`, instaladores, hosts nativos, FFmpeg local ou workflows de release do Agent** em tarefas web/backend/comerciais. Manter correções do Agent em branches e validar a versão atual antes de distribuir. A atualização dos instaladores exige gate e autorização de publicação.

Atenção: `agent/package.json` ainda contém superfícies legadas 1.0.2. Não “corrigir” isso isoladamente. O contrato 1.0.3 usa `agent/src/index-v103.ts` e os workflows específicos de 1.0.3.

## 4. Standard e VIP compartilham o core

- Standard e VIP devem reaproveitar motores, componentes e contratos comuns sempre que possível.
- VIP não é um segundo produto técnico; comercialmente usa Projetos/pacotes próprios, mas todas as câmeras VIP usam o plano técnico `intensive`.
- “Online” nunca significa automaticamente “Monitorando”.
- Ausência de acontecimentos não prova falha.
- Continuidade entre câmeras/pessoas é correspondência provável e não biometria.

## 4.1. Regra permanente — câmeras dedicadas às integrações PDV

- Uma câmera explicitamente vinculada a terminal/zona de uma integração PDV ativa é **dedicada às vendas** na experiência do cliente, independentemente do fornecedor (PDV Legal, Syndata ou futuros). A regra é por câmera, não por organização inteira, e não depende de já haver vendas no período.
- A tela de Acontecimentos deve exibir nessa câmera somente vendas, cancelamentos/estornos, miniaturas, vídeos e análises vinculados à venda. Não mostrar acontecimentos convencionais duplicados dessa câmera, nem substituí-los por uma associação aproximada de horários. Preservar os registros de origem e a captura necessária para evidências.
- Câmeras não vinculadas à integração continuam mostrando acontecimentos convencionais e suas evidências. Respeitar organização, local, câmera e filtros; não ocultar acontecimentos das outras câmeras.
- Reutilizar os gráficos existentes: vendas por horário nas câmeras integradas e acontecimentos por horário nas câmeras convencionais. Em escopo misto, manter as séries separadas por câmera/fonte, conforme o comportamento já homologado. Nunca contar movimentos da câmera de caixa como vendas. O gráfico e a lista devem respeitar a mesma janela de visibilidade.
- Reutilizar o motor de evidências, cards, detalhes, filtros e relatórios existentes. O adaptador do fornecedor apenas normaliza vendas e vínculos; não criar layout ou motor paralelo. Uma venda sem vídeo deve informar que a evidência está pendente/indisponível, nunca inventar vínculo, estimativa ou perda. Com dois caixas na mesma câmera, exigir o vínculo exato terminal/zona.
- Homologar câmera exclusivamente PDV sem vendas, com vendas, escopo misto com câmera convencional, filtros por local/câmera, cancelamentos e ausência de integração; preservar o comportamento da PDV Legal e dos clientes sem integração.

## 5. Política de IA — migração definitiva Luna

Fonte técnica: `src/ai/model-policy.ts`.

- Standard e VIP OpenAI: `gpt-6-luna`.
- `gpt-5-nano` é histórico financeiro, não modelo operacional (encerramento 11/12/2026).
- O vínculo com Projeto VIP, não o plano `intensive` nem o nome do modelo, permite Ling.
- Visão estruturada usa `low`; rota econômica Standard não crítica usa `none`, salvo câmeras temporais específicas. Não alterar PDV ou Ling.
- Pesquisa IA continua determinística sempre que possível; OpenAI é fallback quando necessário.

Piloto de imagens VIP autorizado em 26/10/2026: `MONITORIA_VIP_VISION_MODEL=inclusionAI/Ling-3.0-flash-VL`
seleciona Ling via DeepInfra somente nas imagens VIP, incluindo perfil inicial.
Standard e Pesquisa IA mantêm a política acima. Regras e reversão: `docs/operations/VIP-LING-PILOT.md`.

## 6. Supabase e Vercel

Acesso de inspeção pode ser usado para diagnóstico.

Sem pedido explícito do responsável:
- não aplicar migration;
- não executar `update`, `delete` ou alteração de configuração em produção;
- não mudar variáveis de ambiente;
- não disparar deploy manual;
- não alterar domínio ou billing.

Migrations já aplicadas são histórico executável: **nunca apagar ou reescrever migrations antigas**.

Projeto Supabase MonitorIA: `xwejfayeackbrilipgrj`.
Projeto Vercel MonitorIA: `prj_5YEoHm2nwgMhcQZooDGSYm4okdvk`.

## 6.1. Regra permanente — teste estendido e homologação comercial assistida

Quando o responsável autorizar um período de testes maior que o trial convencional, uma implantação assistida ou uma cortesia antes do início comercial, **usar o mecanismo existente de assinatura gerenciada com cortesia (`managed_monthly`)**, homologado na Dreams Foods e reaproveitado no Bom Preço em 08/12/2026. Não criar outro tipo de trial, assinatura, exceção global de entitlement ou fluxo de cobrança para essa finalidade.

- O trial Standard automático de 24 horas permanece inalterado. A cortesia gerenciada é uma modalidade assistida, não uma execução, extensão ou reinicialização de `trial_runs`. Não consumir o trial convencional para liberar uma homologação técnica.
- Antes de qualquer alteração, conferir a organização, câmeras, locais, vínculos ativos do Agent, perfis, assinaturas existentes, preço negociado e datas. Registrar somente o escopo e prazo autorizados pelo responsável; não copiar IDs, valores, datas ou quantidade de câmeras de outro cliente. Se o prazo não estiver definido, obter a autorização específica antes de conceder ou estender a cortesia.
- Reutilizar `billing_accounts.metadata.managedMonthly` (versão 1, `monthlyAmountCents`, `cameraCount`, `siteCount`, `cameraIds`, `configuredAt`), preservando demais metadados e o valor comercial acordado. Usar `source: "managed_monthly"`, `courtesy_until`, `max_cameras` e indicação de cortesia sem cobrança conforme o caso. Não substituir o preço comercial gerenciado pelo preço de catálogo do plano técnico.
- Criar ou ajustar `camera_subscriptions` **somente para as câmeras autorizadas**, com `status = 'active'`, plano técnico e versão de preço de catálogo compatíveis, período delimitado e `metadata.source = 'managed_monthly'`, `authorized_setup = true`, `courtesy_until` e `no_charge = true` quando a cortesia for gratuita. Manter o plano técnico da câmera coerente com a assinatura. Para piloto de evidências PDV que exige `intensive`, usar esse plano na câmera de caixa. Outras câmeras devem manter seus planos e autorizações originais.
- Para cortesia gratuita sem renovação, manter `cancel_at_period_end = true`, `grace_ends_at` no limite autorizado e nenhuma cobrança/renovação automática programada para a cortesia (verificar `next_invoice_at` e jobs de faturamento; não alterar cobranças legítimas de outros serviços/contratos da organização). Não fabricar pagamentos, faturas pagas ou contratos. O início da cobrança e qualquer prorrogação dependem de autorização do responsável. Ao prorrogar, atualizar datas coerentemente, manter o escopo e registrar a justificativa.
- Manter `entitlement_enforcement_enabled = true`. Não desabilitar a fiscalização comercial, não alterar RLS/autorização de tenant, não habilitar todas as câmeras cadastradas e não usar `operational_access_enabled` como substituto do entitlement: essa opção tem finalidade operacional distinta.
- Aplicar somente mediante autorização explícita de produção, com operação transacional, escopo por organização/câmera/Agent, proteção contra duplicatas e registro em `audit_logs` do plano, início/término, motivo e natureza gratuita. Preferir os fluxos administrativos existentes; quando for necessária manutenção de dados autorizada, seguir a seção 6 e preservar histórico, credenciais, pareamentos, perfis e dados de vendas.
- Verificar por leitura independente após a alteração: assinatura ativa e dentro da janela, câmera e plano corretos, quantidade de câmeras habilitadas, valor contratado preservado, ausência de cobrança não autorizada e expiração/renovação coerentes. Confirmar que o Agent recebeu a configuração e que existe captura real (quadros/buffer), acontecimento e vídeo. Em PDV, comprovar venda real associada ao terminal/zona e vídeo correto; entitlement ativo ou venda recebida isoladamente não significa evidência disponível. Registrar bloqueios de integração separadamente, sem declarar piloto funcional antes da validação.

Referências de operação: Dreams Foods (assinaturas gerenciadas com cortesia) e Bom Preço (uma câmera Intensivo, valor gerenciado preservado, cortesia de 24 horas sem trial convencional). Estes são precedentes do procedimento, não valores padrão para novos clientes.

## 7. Privacidade e segurança

- Credenciais de câmera permanecem locais e nunca devem aparecer no servidor, logs ou UI.
- Não implementar reconhecimento facial ou identificação civil.
- Não prometer leitura de placas.
- Nunca mostrar RTSP, senha, IP privado ou erro técnico cru ao cliente.
- Clarity pode acompanhar a landing pública VIP, mas **não deve carregar em dashboard, onboarding privado ou telas com evidências de câmera**.
- Buckets/evidências privadas usam acesso controlado/URL assinada conforme o fluxo existente.

## 8. Linguagem para o cliente

Evitar na UI comum: `ONVIF`, `RTSP`, `snapshot`, `frame`, `payload`, `token`, `endpoint`, `RLS`, `SMTP`, `polling`, `x64`, `Agent`.

DVR e NVR podem aparecer. Mensagem de erro deve explicar o que o cliente pode fazer.

## 8.1. Regra editorial obrigatória — gênero feminino

- Tratar o nome próprio como **a MonitorIA**, **da MonitorIA**, **na MonitorIA**, **pela MonitorIA**, **à MonitorIA** em TODA comunicação voltada ao cliente: landing Standard/VIP, /teste, SEO/metadados, dashboard e onboarding, relatórios, Pesquisa IA, suporte, e-mails e notificações.
- Manter o feminino mesmo quando se refira ao software ou serviço. Exemplo: “A MonitorIA encontrou...”, “dados da MonitorIA” e “A MonitorIA usa suas câmeras”.
- “A plataforma MonitorIA”, “a Pesquisa IA” e “a câmera” continuam gramaticalmente femininos; não alterar identificadores técnicos, URLs, IDs, nomes de tabelas, APIs, templates, marcas ou a semântica de termos como “o agente”, “o sistema”, “o conector”.
- **Exceção de integração aprovada:** o texto fixo do template Meta WhatsApp `monitoria_aviso_operacional_v1` deve continuar idêntico à versão aprovada até que `monitoria_aviso_operacional_v2`, redigida no feminino, esteja aprovada na Meta e configurada ponta a ponta. Não trocar texto nem nome de template já aprovado unilateralmente: isso pode interromper notificações de clientes. Todo novo template será no feminino.
- Antes de publicar nova copy, executar busca regressiva por `o MonitorIA`, `do MonitorIA`, `no MonitorIA`, `pelo MonitorIA`, `ao MonitorIA` e variantes em maiúsculas/minúsculas, ignorando apenas referências históricas e a exceção de template acima. Adicionar testes quando a frase for central ou disparada por integrações.

## 9. Entrega e validação

Fluxo oficial da BigCorps:
- GitHub é a fonte da verdade; trabalhar sempre sobre o estado atual do repositório. ZIP não é a entrega padrão.
- Implementações são executadas pelo Codex Cloud a partir de prompts definidos no chat. Se já houver uma branch da tarefa, continuar nela.
- Alterações médias/grandes usam branch temporária. Alterações pequenas e seguras só podem ir direto para `main` com autorização explícita. Nunca fazer merge na `main` sem aprovação explícita.
- Mudanças que exigem validação visual/web, depois de aprovadas, devem ser levadas à branch permanente `staging`, usada para Preview da Vercel. Não usar `staging` desnecessariamente para alterações sem validação visual.
- GitHub Actions fazem parte da validação; executar somente workflows relevantes. No MonitorIA, não compilar Agent/Windows/Linux/release nativa quando a alteração for somente web, dashboard, CSS, texto, documentação ou configuração de agentes. O Agent 1.0.3 continua congelado.
- Política anti-desperdício, obrigatório: ler `docs/operations/GITHUB-ACTIONS-COST-GATES.md` antes de editar CI, Agent ou criar workflows. Nunca reativar build Windows/Linux/assinatura em todo push ou PR. Para mudanças exclusivamente web/documentação, não executar gates nativos. Usar `workflow_dispatch` para suítes de upgrade nativo e releases; concorrência cancelável apenas para validação PR, nunca para builds assinados.
- Executar check/test e build somente conforme o escopo da mudança. Build local pode depender de variáveis disponíveis somente na Vercel; nesse caso usar check/test + GitHub Actions/Vercel do mesmo SHA conforme aplicável. Verificar erros de runtime quando aplicável.

Antes de considerar a implementação concluída, informar: branch, commit, arquivos alterados, testes executados, resultado, limitações/riscos e se está pronto para Preview, teste manual ou merge.

Não fazer push direto no GitHub sem pedido explícito.

## 10. Skills e revisão de agentes

- Skills são auxiliares e nunca prevalecem sobre código/testes/migrations atuais, `AGENTS.md` ou contratos canônicos existentes.
- As Skills oficiais `supabase` e `supabase-postgres-best-practices` (`supabase/agent-skills`) ficam no escopo do projeto para Codex e Claude Code. Use-as conforme o tema quando a tarefa envolver Auth, cookies/sessão, SSR Supabase, RLS, migrations, Postgres, índices, funções/triggers ou Realtime/Storage.
- Nenhuma Skill autoriza alteração de produção: sem migration ou `update`/`delete`/configuração em produção sem pedido explícito. Migrations antigas nunca são alteradas; continuam valendo as regras da seção 6.
- Fluxo preferencial: alteração pequena/trivial usa um agente; alteração crítica usa construtor + revisor independente. Nunca dois agentes escrevem simultaneamente no mesmo branch/worktree.
- Prefira revisão cruzada em auth/autorização, cookies e sessão Standard/VIP, migrations/RLS/Supabase, pagamentos/financeiro, APIs públicas, integrações externas, segurança/privacidade, grandes refactors e futura evolução do Agent 1.0.4.
- Para CSS, copy e alterações triviais, revisão por dois agentes não é obrigatória.
- MonitorIA Agent 1.0.3 continua congelado, conforme a seção 3.
