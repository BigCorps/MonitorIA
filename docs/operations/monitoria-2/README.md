# MonitorIA 2.0 · direcionamento consolidado

Base do motor local: MonitorIA-Inference RC.3.2, `e3657e1d88cb621d5cc067c0cd6d2dc8a6f6ed2e`. Este documento substitui as propostas comerciais conflitantes. Os contratos, preços e direitos já vigentes continuam vinculados ao catálogo original. A expansão experimental é por organização, fonte e tipo de acontecimento, com motor anterior disponível para reversão. Os Agents em uso, o APK Android, o Mosaico e o Protect mantêm seus fluxos nesta etapa.

## Homologação prioritária

O laboratório privado fica em `/vip/homologacao`. Ele só abre quando o ambiente habilita a rota, especifica o UUID da organização e fixa o UUID da conta `financeiro@bigcorps.com.br`. Confere a sessão, o MFA quando exigido, o vínculo de proprietário/administrador, a existência do projeto VIP e que todas as câmeras estão desativadas. Use a configuração da organização somente após confirmar o escopo com o responsável. O atalho VIP da landing Standard fica desabilitado pela configuração padrão desta branch. O domínio, as rotas, o login e as funções comerciais do VIP permanecem disponíveis pela URL original. A mudança ainda aguarda publicação autorizada. Em staging, configure `MONITORIA_INFERENCE_HISTORY_ORIGIN` com a origem exata autorizada.

A consulta somente leitura em 06/12/2026 encontrou uma única organização proprietária dessa conta com projeto VIP, cadastrada como **ConviteIA**, com duas câmeras desativadas. Havia 4.770 resultados Luna e 16.039 resultados Ling não expirados, cada um com ao menos um ativo de evidência registrado. Existia também um resultado Gemma fora do escopo deste comparativo. O registro de storage não comprova que os bytes continuam acessíveis. A abertura do lote depende de confirmar a divergência entre o nome solicitado e o nome cadastrado.

1. Escolha até oito acontecimentos comparáveis, com cenas e recortes representativos de cada tipo. O laboratório lista separadamente resultados históricos de Luna e Ling para facilitar amostragem equilibrada. Cada exportação carrega o modelo atribuído ao trabalho original, latência registrada, custo estimado quando disponível, JSON e evidência permitida.
2. Exporte o lote e processe-o na estação preparada com `scripts.replay_history` do Inference. Use somente o motor local. O serviço temporário recebe apenas o lote, usa uma organização e um worker e publica o primeiro resultado sem esperar o complemento Qwen. O resultado histórico de produção permanece como referência e a saída experimental fica em arquivo local.
3. Importe o relatório na mesma sessão. O laboratório confere o hash exato do lote e os IDs da organização, do acontecimento e da câmera. Revise os quadros ou o clipe original, marque o veredito para cada motor e registre omissões e erros. Corrobore precisão temporal, classes, contagem, incertezas e fatos críticos pela evidência. Compare casos com a mesma cobertura e separe os inconclusivos.
4. Autorize a próxima categoria somente após revisão representativa de falhas e acertos, medição real de latência e recursos e rollback no escopo. Preserve como inconclusivos os casos com ausência de dados essenciais, lacunas ou contagens desconhecidas. A interpretação anterior também pode estar incorreta.
5. Mantenha arquivos de exportação, relatório e revisão em armazenamento privado autorizado. URLs assinadas ficam no fluxo original de acesso ao clipe. Para reprocessamento por vídeo local, use o SHA-256 registrado e o horário comprovado. A exportação de quadros respeita status, exclusão e retenção dos registros e revalida tamanho e hash quando disponível.

A prova local usa uma sequência pública e pesos reais do YOLOX. O runner segmentou quatro quadros, observou o cruzamento da linha e manteve o acontecimento inconclusivo para compatibilidade completa quando faltaram contagens exigidas. Não houve comparação com mídia da organização nesta prova. O complemento real Qwen da RC.3.2 foi verificado em ensaio independente com bloqueio de saída. Nenhuma nova chamada é feita a Luna ou Ling neste laboratório.

## Cloud, Windows e operação

A configuração de captura e recuperação permanece nos componentes já homologados do Agent. O Inference RC.3.2 fornece serviço Windows em sessão 0, captura isolada e telemetria sem mídia. Na DataVirtua, confirme o host, CPU, memória, disco, ocupação, fontes e serviços usando o `deploy/cloud/preflight.sh` do Inference e uma janela representativa. Reuse a entrega local da Intelbras RTMP somente no escopo autorizado. Proteja os serviços existentes e exclua Dreams Foods e Emerson. O plano de operação mantém unidades e orçamentos separados para captura, detecção e Qwen. O rollout ativa fontes progressivamente conforme cobertura e capacidade medida, com pausa e rollback independentes.

O destino para auditoria é a telemetria operacional no Supabase da MonitorIA, com as consultas de `deploy/cloud/audit.sql`. Os limites da RC.3.2 seguem como base. A primeira publicação mira 5 s, 10 s são aceitáveis e 20 s são toleráveis temporariamente com cobertura e fila estável. O complemento preserva a identidade e a revisão do mesmo acontecimento. Métricas e alertas podem ser conectados à auditoria automática depois de aplicar e validar o schema aprovado. O piloto físico Windows deve verificar boot antes do login, reconexão e continuidade após reinício na estação de teste. A aprovação da fase é por caso real, sem nova série de releases obrigatória.

## Catálogo futuro em reais

| Plano | Preço base por câmera/mês | Processamento | Evidências local | Evidências nuvem | Dados |
| --- | ---: | --- | ---: | ---: | ---: |
| Econômico | 39,90 | Local | 3 dias | — | 365 dias |
| Equilibrado | 59,90 | Local ou nuvem | 30 dias | 3 dias | 365 dias |
| Detalhado | 99,90 | Local ou nuvem | 30 dias | 3 dias | 365 dias |

Todos incluem Pesquisa IA e aplicativo conforme sincronização. Detalhado inclui Avisos inteligentes, integração de vendas e relatórios avançados. A integração é por organização e sistema PDV, inclusive quando compartilhada entre filiais. A combinação entre planos é permitida. Cloud está incluída nas modalidades elegíveis. A retenção se aplica a evidências de acontecimentos.

| Posição da câmera | Econômico | Equilibrado | Detalhado |
| --- | ---: | ---: | ---: |
| 1–2 | 39,90 | 59,90 | 99,90 |
| 3–4 | 35,90 | 55,90 | 95,90 |
| 5–8 | 31,90 | 51,90 | 91,90 |
| 9–16 | 27,90 | 47,90 | 87,90 |
| 17–24 | 23,90 | 43,90 | 83,90 |
| 25+ | 19,90 | 39,90 | 79,90 |

O desconto é marginal e pertence ao consumidor final. A cotação mista reaproveita a ordenação existente de maior para menor preço-base. O catálogo candidato é versionado, configurável no servidor, e usa o mesmo motor para os cards e a prévia de onboarding. A publicação e o checkout ativo exigem autorização comercial. Antes disso, simule contratos com integração em poucas câmeras e Cloud com alta carga. Compare receita líquida com custo de processamento, armazenamento, tráfego, PDV e comissões.

Instalação guiada custa R$ 299,90 uma vez. Avisos custam R$ 19,90 mensais em Econômico e Equilibrado e integram o Detalhado. Créditos WhatsApp/SMS seguem os pacotes vigentes. Armazenamento pode usar as mesmas faixas monetárias, com quantidade própria de GB e contabilização independente. Protect custa R$ 49,90 por estabelecimento/mês. Excedentes exigem consentimento. Os relatórios têm página própria e continuam acessíveis segundo os direitos vigentes, inclusive pelos links anteriores.

## Indicação e continuidade

Reutilize `partner_programs`, `partner_memberships`, `partner_links` e `partner_referrals` do hub compartilhado da minhAi. A ConviteIA efetivamente usa `minhAi/app/p/[slug]/route.ts`, `lib/conviteria/parceiros-servidor.ts` e a migração `20261007013000_conviteia_partner_referrals.sql`. O repositório `BigCorps/convite` é uma instância de convite e ficou fora da integração. A implementação web da minhAi usa geração de código e concessões próprias. A MonitorIA reutiliza a aprovação manual e o primeiro toque do hub da ConviteIA.

O escopo ativo exige vínculo manual entre usuário e participação no programa já existente. A tela de candidatos mostra a solicitação de parceria e a possibilidade de renda, sem expor percentuais. Um parceiro ativo vê o próprio link e os totais autorizados. O proprietário configurado e autenticado com MFA registra percentual de 5% a 40%, vigência e justificativa. A comissão é calculada sobre linhas elegíveis recebidas após descontos. A instalação guiada comprovada remunera integralmente o parceiro. Estornos são idempotentes e ajustam o valor líquido. A política comercial de elegibilidade dos adicionais e o pagamento efetivo de parceiros permanecem no backend financeiro a ser autorizado. Nenhuma participação autoriza leitura de monitoramento, eventos ou mídias das organizações indicadas.

A integração usa funções candidatas apenas no hub e exige validação do adaptador de pagamentos e dos totais sincronizados antes de uso. Com a configuração experimental ativa, o onboarding pode registrar o primeiro toque ao criar uma empresa nova. O checkout e a liquidação financeira continuam nos fluxos vigentes nesta fase. A prévia de onboarding persiste escolhas de forma independente e encaminha para a conexão existente após confirmação, sem iniciar período de teste ou cobrança. A evolução do Agent 2.0.0 preserva instalação assistida, pareamento, descoberta/reconexão e caminhos de rollback. O selo VIP futuro e a condição de parceiro são direitos distintos.
