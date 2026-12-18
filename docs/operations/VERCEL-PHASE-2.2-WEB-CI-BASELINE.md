# Fase 2.2 — homologação web da MonitorIA

Diagnóstico em `9ce9a89e2f388856e76de7638882600928e4640f`. O job de referência chegou a 2.196 testes, com 2.162 aprovações, 27 falhas e sete skips. O typecheck terminou com sucesso. As etapas nativas dos Avisos e de build ficaram pendentes nesse run. [Run 50176314077, job 154737239980](https://github.com/BigCorps/MonitorIA/actions/runs/50176314077/job/154737239980)

A reprodução no Cloud, em Node 22, encontrou as mesmas 27 falhas e uma falha intermitente adicional no teste de adulteração RTSP. As correções preservam os contratos de aplicação identificados no histórico, os gates de produção e os cenários existentes.

A branch `fix/phase2-web-ci-baseline` foi atualizada para `d653dbe270eb076dcc09f0d936959342851fe3a7`, a `main` que já inclui os guias de PDV Legal e Syndata.

## Classificação das 27 falhas

| Nº | Cenário no log | Classificação | Correção |
| --- | --- | --- | --- |
| 1 | `admin-video-lab` — FFmpeg fora do bundle | Expectativa desatualizada | Verifica se `vendor-ffmpeg.mjs` é uma etapa do prebuild composto. Mantém a checagem do predev, carregamento externo e destino público. |
| 2 | `agent-0104-api-auth-coverage` — PoP do Mosaico VIP | Expectativa desatualizada | A cobertura exige o método, a delegação e o verificador de cada handler próprio. O novo teste invoca a rota real e comprova assinatura, escopo e consumo do nonce no banco isolado. A regra central permanece para os demais endpoints. |
| 3 | `agent-0104-http-routes-pglite` — marcador `server-only` ausente | Ambiente | Fixa o pacote oficial no lockfile. Seleciona a exportação `react-server` somente para esse marcador no processo de teste. Preserva o erro fora do contexto servidor. |
| 4 | `avisos-customer-ux` — ocultar dispositivo indisponível | Expectativa desatualizada | O caso Standard/VIP mantém o painel oculto quando indisponível. O teste cobre também a condição que permite a instrução de recuperação do Protect. |
| 5 | `avisos-one-click-customer-flow` — restauração do Push | Expectativa desatualizada | Alinha o guarda de visibilidade à variante Protect e exige que a confirmação pendente permaneça oculta durante a restauração. |
| 6 | `avisos-phone-otp-consent` — cadastro após autorizar canais | Expectativa desatualizada | Confere a autorização de todos os canais apresentados e o bloqueio no formulário e no handler. Mantém as verificações de número único, OTP, revogação e grants. |
| 7 | `cloud-assisted-integration` — 404 com backend indisponível | Expectativa desatualizada | Invoca todos os handlers exportados de onboarding, administração e provisionador, incluindo PATCH. Confere 404 sem chamadas externas com flags desligadas, uma flag e produção sem aprovação. O cron exige segredo e retorna o no-op previsto. |
| 8 | `first-access-guidance` — salvar local antes da descoberta | Expectativa desatualizada | Confere o guarda de primeiro acesso e as exceções assistida/gerenciada, mantendo as verificações de que o fluxo não insere uma câmera antecipadamente. |
| 9 | `first-access-guidance` — release do download | Expectativa desatualizada | Alinha a versão esperada a 1.0.9 e conserva a igualdade dos três URLs imutáveis e a proteção contra `latest`. |
| 10 | `landing-differentials` — posição dos cards | Expectativa desatualizada | Verifica a ordem hero, cards e demonstração com o vídeo já inserido na página. Mantém a checagem de que o conteúdo Standard não aparece na VIP. |
| 11 | `meeting-child-search-ux` — filtro etário de Acontecimentos | Expectativa desatualizada | Confere o valor nulo quando ausente, a passagem pela consulta e o argumento explícito do RPC. Preserva o limiar e as verificações de escopo. |
| 12 | `pdv-current-stack-roundtrip` — percurso sintético JPEG/IA | Referência incorreta | Usa o fixture canônico da sessão temporal e conserva a migration ativa de contabilização e todo o percurso. |
| 13 | `pdv-difference-pagination-ties` — coerência entre seleção e exibição | Expectativa desatualizada | Verifica que a lista recebe as vendas selecionadas da página fiscal e que a comparação parte do agregador comum nos dois caminhos. Conserva os casos de empate, paginação e paridade das divergências. |
| 14 | `pdv-legal-sync-and-vision` — renovação antecipada | Expectativa desatualizada | Testa os limites exatos de 10% e do teto de cinco minutos da política atual, concorrência na renovação e preservação do token novo após invalidar o antigo. Mantém o teste de repetição única após 401. |
| 15 | `pdv-sale-evidence-independence` — vídeo fiscal após erro da IA | Expectativa desatualizada | Substitui o reconhecimento de texto e comentário por consulta real via SDK no transporte isolado. Confirma mídia e resumo fiscal preservados quando a consulta exata por IDs falha, ausência de busca de vídeo genérico e independência na leitura resumida. |
| 16 | `pdv-sale-expanded-and-navigation` — marcador `server-only` ausente | Ambiente | Executa os testes de navegação no contexto servidor. O teste que antes não carregava também comprova que a navegação preserva o contexto e mantém imagens, vídeo e interpretação fora de um painel recolhível. |
| 17 | `pdv-temporal-reconciliation-postgres` — snapshot privado e fencing | Referência incorreta | Usa calibração, sessões e reconciliação de fixtures canônicos, na mesma ordem do teste original. |
| 18 | `pdv-temporal-storage-postgres` — replay e uso persistido | Referência incorreta | Aponta a sessão temporal para o fixture histórico. A contabilização continua sendo aplicada a partir da migration ativa no banco descartável do teste. |
| 19 | `pdv-unified-visual-estimate` — oito latas em dois vídeos | Expectativa desatualizada | Mantém oito unidades, verifica divergências nos dois sentidos com vídeo completo e garante que itens cancelados não sejam subtraídos duas vezes. |
| 20 | `pdv-visual-calibration` — OFF, hash e revogação | Referência incorreta | Usa o fixture de calibração preservado. Mantém todas as verificações de aprovação, hash, retenção e revogação. |
| 21 | `pdv-visual-queue-postgres` — OFF, isolamento e fencing | Referência incorreta | Carrega fila e retentativa históricas no PGlite, na ordem original. |
| 22 | `pdv-visual-queue-postgres` — desligamento e teto de tentativas | Referência incorreta | Usa os mesmos fixtures e preserva o cenário que encerra a autorização durante a operação. |
| 23 | `pdv-visual-queue-postgres` — retentativa e backoff | Referência incorreta | Preserva a execução SQL real e os asserts de fencing e backoff. |
| 24 | `pdv-visual-storage` — armazenamento atômico e imutável | Referência incorreta | Carrega os fixtures de fila, retentativa e armazenamento. Preserva os cenários de resultado fora de escopo e métricas inválidas. |
| 25 | `phase12-launch-gate-intelligent-alerts` — catálogo | Expectativa desatualizada | Confere os mesmos 12 alertas da Fase 12 e a entrada de atraso fiscal, com 26 códigos únicos. |
| 26 | `storage-streaming` — SSR antes das métricas | Ambiente | O harness passou a fornecer a dependência de cobrança gerenciada. A promessa de métricas segue pendente até o teste verificar a navegação e o estado de carregamento. |
| 27 | `vip-gate6` — plano técnico na landing | Expectativa desatualizada | Confere `intensive` na configuração técnica e sua ausência na copy pública. Preserva os requisitos de avaliação consultiva e privacidade. |

A classificação do conjunto original é de 16 expectativas desatualizadas, oito referências incorretas e três problemas de ambiente. A investigação confirmou os contratos que a aplicação já executava. O cache de token segue a margem introduzida em `dcddf272` e a conferência fiscal segue a regra de unidades líquidas de `09390611`. Nenhuma reversão dessas regras foi necessária.

**Falha adicional reproduzida no Cloud.** `cloud-rtsp-source-seal` alterava o último caractere Base64url, que podia mudar apenas bits de preenchimento. O teste agora altera bytes cifrados e bytes da tag de autenticação separadamente, de modo determinístico. O comportamento da cifra e os gates cloud-assisted permanecem os mesmos.

**Origem do SQL isolado.** Os quatro fixtures guardados em `android-agent/tools/fixtures/pdv-temporal-legacy` têm os mesmos blobs Git do pai de `a0262abd`. Os dois fixtures complementares, de retentativa e armazenamento visual, foram extraídos sem edição de `242ce63a0db93f2e25b0883520cd2a5605c80f90` e ficam em `test/fixtures/pdv-temporal-legacy`. As migrations do projeto e dos ambientes de produção ficam fora desse procedimento.

## Os sete skips do job de referência

| Teste | Pré-requisito e interpretação |
| --- | --- |
| Câmera H.264 sintética via RTSP e reconexão | Opt-in de transporte real. Usa `MONITORIA_SYNTHETIC_MEDIAMTX` e a versão MediaMTX 1.21.1 com SHA-256 pinado pelo repositório. |
| MediaMTX com duas câmeras, reload e revogação de caminho | Opt-in de mídia e interface local. Usa `MONITORIA_MEDIAMTX_PATH` com o mesmo binário verificado. |
| Cloud-assisted com concorrência, MFA e isolamento no PostgreSQL | Opt-in `MONITORIA_TEST_DOCKER=true`. Banco descartável, sem portas publicadas ou credenciais de produção. |
| MP4 sintético, FFmpeg e ONNX CPU | Opt-in `PDV_TEST_MODEL_PATH`, OpenCV/Numpy fixados e peso YOLOX com SHA-256 verificado. É um teste sintético com resposta inconclusiva prevista. A avaliação e distribuição comercial dos pesos são etapas separadas. |
| Recuperação real de MP4 com ordem, orçamento e IDs estáveis | Requer o decoder pinado em `runtime-assets/pdv/ffmpeg.gz`. |
| Decoder adaptativo com timestamps reais e orçamento | Mesmo decoder pinado. |
| Decodificação real do início, meio e fim da venda | Mesmo decoder pinado. |

Os sete skips são condicionais e intencionais com o ambiente padrão. Os quatro opt-ins deixam uma lacuna no job padrão quando não há um perfil complementar. Os três testes do decoder ficam ausentes da primeira execução de `npm test` e são reexecutados hoje após a preparação do decoder no prebuild. A homologação local preparou os pré-requisitos explicitamente.

## Homologação local em Node.js 22.24.0

O `npm ci` instalou 92 pacotes a partir do lockfile. O `npm run check` passou. O `npm test` passou com **2.200 testes aprovados, zero falhas e zero skips**, incluindo os sete cenários que o job de referência ignorou. O `npm run build` passou em checkout limpo com os valores de teste de `validate-web.yml`. O prebuild atual executou 374 testes dos 61 arquivos, todos aprovados, e o Next.js gerou as 67 páginas previstas na etapa estática.

O PostgreSQL nativo dos Avisos passou com código de saída 0. O script `tests/avisos-postgres/run.sh` usou PostgreSQL 17.6 da imagem fixada por digest e um contêiner descartável sem rede. Passaram 105 testes de regressão e as verificações SQL de rollback, reaplicação em banco descartável, consentimento, autorização, integração financeira e zero clientes habilitados. O cenário de controle também reproduziu as duas falhas esperadas na versão anterior dos procedimentos financeiros.

Em mídia, FFmpeg e ffprobe 7.1.5 processaram vídeos sintéticos e o decoder pinado validou os hashes do gzip e do executável antes de fazer um round-trip MP4. Os perfis focados passaram com 22 testes de mídia, dois de ONNX CPU e um cloud-assisted com concorrência, MFA e isolamento no PostgreSQL. Os assets do MediaMTX 1.21.1 e do modelo YOLOX foram verificados por SHA-256.

O smoke HTTP executou os sete métodos do Next em cada uma das seis rotas cloud-assisted e no cron de e-mail. Com o gate desligado, os handlers de onboarding, admin e provisionamento retornaram 404, os métodos não suportados retornaram 405 e `OPTIONS` retornou 204 com `Allow` exato. O cron retornou 401 sem segredo e 200 com `skipped` ao receber o segredo de teste. Com os gates ligados só no servidor local, as rotas devolveram 401 sem sessão ou assinatura e 403 para mutações de outra origem.

## Proposta para a próxima etapa, sujeita à revisão

1. **Preparação web explícita.** Extrair da cadeia de prebuild um comando de preparação com `vendor-ffmpeg.mjs` e `vendor-pdv-decoder.mjs`. Rodá-lo antes dos testes de mídia e antes do empacotamento a partir dos mesmos componentes verificados. Manter o predev necessário ao Vídeo Lab. O contrato do decoder inclui hash do gzip, hash do executável e smoke sintético. Preservar esses três gates.
2. **Uma execução por conjunto em cada homologação.** Os 61 arquivos distintos do prebuild já pertencem ao glob de `npm test`. Registrar o inventário e preservar todos esses cenários no gate web, com a preparação nativa antes dos testes que dependem dela. Fazer o inventário detectar perda de cobertura. Tratar os quatro opt-ins com perfis explícitos de verificação web e medir se cabem no gate principal ou em um gate complementar. O build seguinte consome a preparação e os resultados com os testes já executados.
3. **Cache com identidade verificável.** Cachear os downloads npm por lockfile e validar via `npm ci`. Para assets, usar chaves que incluam hash aprovado e plataforma. Verificar o binário mesmo em cache hit e recuperar uma entrada inválida de uma origem conhecida. Para compilação, isolar chaves por sistema, arquitetura, libc, versão exata do Node, versão do Next, lockfile e parâmetros de build sem segredos. Cache serve para acelerar, sempre com gates executados no SHA corrente.
4. **Aprovação vinculada ao SHA e ao artefato.** Registrar SHA e árvore candidatos, imagem e versão do Node, hashes do lockfile e das ferramentas, resultados por perfil, e digest do build. Restringir aprovação de publicação ao SHA realmente aprovado, incluindo o commit resultante da fila de merge quando aplicável. Para integração Git, exigir o status desse SHA como condição de publicação; para pipeline por artefato, promover o mesmo artefato de produção validado, com atestação e digest verificados. Proteger credenciais e exigir revisão humana para publicação. Escolher um único responsável pelo build de deploy para evitar que Git e CI publiquem a mesma revisão.
5. **Previews e deploys sob demanda.** Preservar os gatilhos e a concorrência cancelável do workflow web. Planejar homologações visuais apenas em `staging` quando necessárias, ignorar builds de revisões sem mudanças implantáveis e evitar reexecutar artefatos para SHA já aprovado com as mesmas entradas. Validar as opções de Git e Deployment Checks disponíveis na conta antes de propor a ativação. Uma alteração no texto de documentação não deve exigir preview nem workflow nativo.
6. **Node de build e execução.** O projeto declara 22.x e o Actions usa 22, enquanto a consulta de leitura ao projeto na Vercel confirmou 24.x. Validar 22 e 24 com instalação limpa, typecheck, servidor Next, testes de autenticação, mídia e streams e comparação de artefato/telemetria no mesmo SHA. Confirmar também a versão das funções, OpenSSL e dependências nativas. Alinhar build e runtime ao contrato aprovado, com plano de rollback e autorização separada para qualquer mudança na Vercel.

Referências de implementação futura [política de custos do repositório](GITHUB-ACTIONS-COST-GATES.md), [gatilhos Git da Vercel](https://vercel.com/docs/git) e [Deployment Checks](https://vercel.com/docs/deployment-checks).

A implementação, as medições e a sequência de ativação estão no [registro operacional da Fase 2.2B](VERCEL-PHASE-2.2B-WEB-CI.md). Este relatório permanece como referência da Fase 2.2A.

## Riscos para revisão

- Em cache frio, a preparação depende da disponibilidade da origem externa do decoder. A mudança futura precisa validar a recuperação de cache corrompido e medir duração e taxa de acerto antes de assumir economia.
- O workflow padrão ainda deixa quatro cenários opcionais sem cobertura quando não recebe os pré-requisitos. Medir custo e estabilidade dos perfis de Docker, MediaMTX e ONNX antes de tornar a execução obrigatória.
- O botão de merge pode produzir um SHA diferente daquele aprovado em uma branch. A regra futura de publicação precisa definir qual SHA e qual artefato o gate autoriza.
- A paridade do Node de produção segue pendente. A homologação desta fase usa 22.x e a Vercel ainda declara 24.x.
