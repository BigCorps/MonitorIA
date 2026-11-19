# Android SK210 — captura temporal e conciliação no runtime atual

## Estado e proveniência

Continuação da PR88, base Android `a0824038897b541f6ffa65ac5ed544c0335ebbb8`, sincronizada com a main `4347ecdcddea5f88da23c5953094f51bcdf36598` **na feature**, sem merge na main. Reuso seletivo de `094be472c5d50acdc2ebfc93fee786f8ba945a62`: ingestão, fila temporal, análise agrupada, conciliação determinística, retenção, evidência privada e cartões. O lote Android não importou a implementação Windows, FFmpeg, worker Linux/Inference, PDV comercial paralelo ou as migrations de Avisos daquela branch. Posteriormente, a main `cd47b509522a03a13a75ffa03d44261ed32d72b1` (PR113) foi integrada nesta feature, preservando integralmente seu backend e suas implementações Windows sem editá-las. O diretório Android permanece byte a byte igual ao APK Preview de fonte `0713c27d52e071e643c7de8b27e6c210fab58aaf`. Os módulos de calibração temporal herdados da main não constituem produtor de prova homologado nem autorizam ativação. Main/suporte/Ling atuais foram preservados.

APK: mesmo package `cam.monitoria.agent.privatepilot`, versão `0.2.0-private`, versionCode **2**. Mantém identidade Ed25519 por instalação e o contrato PoP v1 sobre método, URL, nonce e SHA dos bytes originais. Nenhuma credencial do PDV é entregue ao aparelho. A assinatura da atualização deve reutilizar exclusivamente o certificado definitivo já provisionado; não gerar outra chave nem desinstalar para atualizar com fila pendente.

## Implementado

| Etapa | Comportamento |
| --- | --- |
| Autorização | Cadastro Android server-side por organização/local/câmeras; coluna nullable `pdv_camera_id` escolhe uma câmera explicitamente. Uma autorização PDV habilitada por organização; nenhuma escolha automática da primeira câmera. Binding de terminal/zona/perfil ativo, entitlements e allowlist formal revalidados. Tudo nasce OFF. |
| Captura | Modo PDV separado, 250ms/4fps configurados, JPEG320×180 com máscara da zona; modo comum continua1fps/3imagens. Janela máxima48imagens/~12s e2.5MB, corpo4MiB. Recursos: limites existentes160MiBPSS,25%CPU de um core,512MiB livres, thermal<3, no máximo2decoders hardware já autorizados. São tetos configurados, não medições SK210. |
| Tempo e cobertura | Monotonicidade e lacunas reais observadas na amostragem; `SurfaceTexture.timestamp` vinculado ao JPEG/SHA/evidenceId, **reported_unverified**. Reinício/PTS reverso/lacuna encerram a janela, mudam continuidade e não inventam UTC. Lease PDV≤60s em relógio monotônico; rollback do relógio não a prolonga. Clockjump pausa até configuração nova. Decoder é interrompido no próximo tick≤2s; GPU/JPEG já recusam amostras após o deadline. |
| Cadência | Início de janela no máximo a cada12s, inclusive fechamento quieto; orçamento persistido no cofre sobrevive a recriação de lane/processo. Reinício do equipamento impõe60s conservadores; boot desconhecido bloqueia PDV. Lacuna por orçamento é explícita. Uma janela nunca é declarada compra inteira (`sessionComplete=false`). |
| Fila | SQLite v3, AES-GCM Keystore, limites separados event600KB/PDV4MiB e128MiB total; checkpoints, recuperação, backoff e ACK próprio. CursorWindow6MiB atende os blobs limitados. MesmoID com outros bytes não substitui evidência. Até3uploads por poll20s, com orçamento10s de drenagem e limite persistido de6tentativasPDV/min incluindo retries; a fila comum não fica bloqueada pelo limite PDV. |
| Ingresso e ACK | Rota Android específica; PoP/tenant/site/câmera/capture_session, contexto/PTS/hash validados. Reserva durável de upload antes do Storage privado. Registro temporal+receipt Android são uma transação: conflito por stream/window gera rollback e nunca deixa tarefa elegível para IA. ACK só após commit, com SHA do corpo, câmera, organização e capture_session. Perda do ACK permite reACK dos mesmos bytes sem novo provider, inclusive após mudança do escopo PDV; não contorna revogação da identidade. |
| Processamento | Runtime web existente; uma chamada agrupada por tentativa, nunca por quadro. Um lease por organização, fencing, até3tentativas por sessão, uso desconhecido não vira custo zero. Nenhum host dedicado/VM/GPU ou motor de IA novo. |
| Custos | Limites rolling24h GLOBAL e por organização com valores iniciais **ZERO** e ledger de tentativas comprometido antes do provider. ACK perdido/crash/expiração não devolvem tentativa. Excluir organização não apaga o ledger/global cap. Uploads limitados a500sequências/500MiB por24h, além da cadência. Esses limites de Storage não equivalem a orçamento financeiro. |
| Conciliação | Usa somente a observação armazenada e dados normalizados reais das vendas. Cron existente, quando autorizado, faz recheck determinístico de venda tardia/cancelamento sem chamar visão novamente. Filial, terminal, fuso, clock, quantidade, estorno, abandono e sessões simultâneas permanecem separados. Nunca inventa SKU. |
| Dashboard | Painel existente de acontecimentos recebe cartões, andamento, espera pela venda, revisão/inconclusivo, falha e configuração inativa. Quantidades só são expostas quando há semântica comparável no contexto verificado. Evidências privadas exigem autorização atual; links assinados não excedem o prazo da sequência. Online não significa conferência ativa. |

## Retenção — exceção explícita, nunca ACK inventado

Envio normal remove a fila somente com ACK durável correlacionado. Há uma **exceção de privacidade** para imagens PDV: a configuração autorizada exige política explícita de24h. Sem comunicação por esse prazo, imagens ativas/na fila são purgadas em transação local, conservando SHA, IDs, quantidade de bytes e motivo `retention_24h` por7dias. Isso é perda/expiração de evidência, **não entrega bem-sucedida**; a interface informa as sequências expiradas. Checkpoints expirados são tratados antes da recuperação e nunca voltam ao upload. O modo comum preserva a retenção anterior. A aprovação operacional precisa confirmar essa política; retenção finita offline não pode prometer armazenamento eterno até ACK remoto.

No servidor, retenção temporal elimina somente caminhos validados do bucket privado e conserva o ledger de admissão. Continua desativada até instalação/configuração autorizadas. Não há scheduler novo nem ativação automática.

## O que NÃO está homologado

- A taxa configurada de4fps não comprova frames úteis do SK210 nem PTS confiável da câmera. `SurfaceTexture` não fornece automaticamente UTC da câmera; o relógio/latência/decoder exigem medição física independente.
- O modelo genérico não é detector certificado. Mesmo diagnósticos aritméticos sintéticos corretos continuam `model_not_homologated`. Sem prova temporal aprovada, cobertura completa e unidades comparáveis, não há conclusão sobre divergência real.
- Os helpers de calibração de run da branch094 exigiam colunas não existentes e não estavam conectados. **Não foram importados nem apresentados como produtor operacional.** O APK agora produz observações PTS/SHA reais não aprovadas; a aprovação humana de calibração/cobertura/modelo continua gate de homologação. Nenhuma aprovação é criada por upload.
- As janelas são parciais; a associação inequívoca de compra completa não pode ser inferida de quietude/motion ou de cupons vizinhos. Assim, “sem divergência observável” certificado permanece bloqueado até esses gates, em vez de ser fabricado para tornar a UI verde.
- O teste SQL usa PostgreSQL17.6 nativo com dependências sintéticas compatíveis e metadados revisados, **não um clone integral da produção**. Não homologa locks/restore da produção.
- Testes locais JVM/SDK/emulador não equivalem a funcionamento24/7 em SK210, imagem real, MDM, RAM/temperatura/consumo medidos, câmera física ou atualização de APK assinado1→2. O teste de SQLite2→3 usa schema real sintético e a mesma chave local; reinstalação do APK atual é outro teste, não prova o upgrade físico anterior.

## Migrations pendentes / ordem

Históricas existentes na main não foram alteradas. Sem aplicar remotamente:

Ordem versionada e SHA256 (inclui retry/storage herdados da PR113; nenhum arquivo aplicado nesta rodada):

| Migration | SHA256 |
| --- | --- |
| `20261020193837_android_private_agent_authorization_off.sql` | `4b4b3069cc248dc75fe398658584dded5380c25bd82f5617b902f460a49a6c88` |
| `20261027190220_pdv_visual_queue_off.sql` | `98139ae78e136909c641b34966f88a61aa4d435362dba40fe27cd3cc042a9c5a` |
| `20261027194524_pdv_visual_retry_off.sql` | `922cfad53e9dfd0971691178b683ba4aabb6d093d901f99cb2a817b7dc5eaac8` |
| `20261028010751_pdv_visual_storage_off.sql` | `da5c87481d2e885fddef26e265280a85e591e4252111679b4f82b5f5b74364a3` |
| `20261028013121_pdv_visual_calibration_off.sql` | `df4b1357e2cf506739cb02f6f768d30770f80cf84a8aa62cb9cba47ba89b6280` |
| `20261028134816_pdv_temporal_sessions_off.sql` | `c9dbddc05ed1482e40916244071e34282c3f1201a3effa21fe4a1af8f01ace0e` |
| `20261028190243_pdv_temporal_reconciliation_off.sql` | `5f16b923d0503259425d40e3bb1e133fc06dd199b62864d9f02049502d541c2b` |
| `20261030180410_android_pdv_temporal_receipts_off.sql` | `c2c976c02a20d1c540f60245ec195dccd1c182117ca364c470e9c96674b0586f` |

A produção inspecionada pelo responsável permanecePG17.6/214migrations, sem schema Android/temporal. A comparação real cobre metadados selecionados (221 colunas e43 constraints), não paridade integral de roles, extensões, funções e permissões. A suíte local usa schema sintético compatível, sem dados de clientes; não substitui clone fiel. Antes de instalar: backup/restauração, paridade completa, lock_timeout/statement_timeout, janela e rollback aprovados; revisar dependências já aplicadas por versão/hash. Não reaplicar migrations históricas nem aprovar o bundle por suposição.

## Checkpoint de operação

Sem autorização adicional, NÃO aplicar migrations, alterar flags/permissões/segredos, testar IA paga ou imagens/clientes reais. O APK pode ser compilado/assinado como Preview sem habilitar o backend. Depois de QA: instalar o bundle em homologação fiel; autorizar instalação/org/site/câmera/terminal/zona; escolher `pdv_camera_id`; ativar gates/configuração só no piloto; aprovar orçamento inicial explicitamente (proposta conservadora:10tentativas/org/24h e20globais, não configurado). O máximo configurado4096tokens de saída/chamada não é estimativa de preço: custo por imagem/token deve ser medido com autorização paga separada e uso real reportado. Nenhuma chamada paga foi feita nesta rodada.

Rollback: retirar autorização/PDVgate/capacidade de IA, parar a captura no app e preservar fila/recibos; retornar ao modo comum somente por configuração explícita. Não apagar cofre, trocar package/chave, desinstalar ou presumir estorno. Main, Windows/Linux, FFmpeg, TWA, suporte e demais produtos permanecem fora deste lote.

### Rollback do APK e do banco local

APK1/code1 não é rollback seguro do APK2/code2: Android bloqueia downgrade de versão e SQLite3 não deve ser reaberto por código que só conhece schema2. O rollback imediato é **desativar PDV no servidor e manter APK2, identidade, fila e modo comum autorizado**. Não usar desinstalação ou downgrade destrutivo. Uma reversão binária exigiria novo versionCode superior e compatibilidade explícita com SQLite3, mesma assinatura e ensaio de upgrade separado.

## Evidência de validação local do lote

- TypeScript e build web completos: PASS. Suíte web: **1.339 testes, 1.338 PASS, zero falhas, um skip preexistente**. O inventário de auth aceita apenas a nova delegação exata ao handler PoP e recusa parse pré-auth; o wrapper também foi exercitado funcionalmente (401 sem autenticação, 400 para câmera divergente com PoP válido).
- Node de contrato/auth/PDV: **22/22 PASS**, incluindo os dez cenários sintéticos pedidos, MAX64/JPEG2.5MB/contexto limitado, ACK, clocks, quantidades e TTL da evidência.
- PostgreSQL17.6 nativo com redeNONE: **21/21 regressões Android anteriores e17/17 novas**. Migration completa/dependências, RPCs reais, rollback, conflito de corpo/stream com ausência de órfão elegível ao worker,12 concorrentes, tenant/ACL/revogação, orçamento zero/ACK desconhecido/corrida e preservação do cap global após excluir organização. Fixture sintético explicitamente parcial.
- Kotlin/JVM: **31/31 PASS**. Debug, release unsigned local, AndroidTest, lint e inventário de licenças: PASS;21 dependências, nenhuma licença pendente. O certificado de distribuição não foi gerado nem usado nesse build unsigned.
- **28 testes instrumentados são exigidos pelo driver**, incluindo SQLite2→3 e o novo teste RTSP sintético real Media3/SurfaceTexture250ms→JPEG/PTS/ROI. Foram compilados localmente; a execução do emulador pelo Preview assinado é um gate separado, não uma aprovação física antecipada.
- Driver de publicação: **41/41 PASS**, mantendo contagens exatas e bloqueio para falha/skip, com os novos testes Node e PostgreSQL obrigatórios. Nenhum CI nativo foi disparado durante essas verificações locais.
- Microbenchmark local JVM:48samples por janela, JPEG sintético de6bytes, payload máximo16.552bytes, p50 **4,812ms**, p95 **41,425ms**. Mede somente acumulação/serialização/validação neste runtime; **exclui JPEG/GPU/SQLite/rede/energia/SK210**. Não prova4fps úteis, RAM/CPU, latência ponta a ponta nem autonomia no equipamento.

Comandos reproduzíveis: `npm run check`; `node --import tsx --test --test-concurrency=2 test/**/*.test.ts`; `python3 android-agent/tools/test-postgres.py`; `python3 android-agent/tools/test-pdv-postgres.py`; `python3 android-agent/tools/test-downloads-preview.py`; Gradle `assembleDebug assembleDebugAndroidTest assembleRelease lintDebug testDebugUnitTest licenseInventory`. O build web local usa somente placeholders públicos sintéticos, sem segredos reais ou chamadas pagas.

## Sincronização com a PR113 / controle de regressão

A sincronização da main `cd47b509522a03a13a75ffa03d44261ed32d72b1` preserva o subtree `android-agent` da fonte assinada `0713c27d52e071e643c7de8b27e6c210fab58aaf` e o subtree `agent` da main. As resoluções combinam o contrato Windows de assignments/zones apenas para instalações não Android, mantendo o allowlist/lease/ACK Android, TTL de evidências, estados honestos e uma única execução de painel/retenção. Removido somente o arquivo gerado `supabase/.temp/cli-latest`.

Regressão herdada observada no runtime local: `test/agent-integration-source-sequence.test.ts`, caso “SYNTHETIC original TS sampling preserves nonzero run PTS across reset segments and B frames”, falha também isoladamente com FFmpeg `7.1.5-0+deb13u1`: último PTS observado `8960ms`, expectativa `8900±2ms` (primeiro `5000ms`). O código Windows e o teste são byte a byte iguais à main (blobs `80c48273079c03ca6f2d5ef4b19de7a23eccff7f` e `25013db3419d91da5d86aa0a6749410b959d6467`). Não foram modificados nem suas tolerâncias relaxadas. Esta execução não homologa a suíte integral Windows e não autoriza ativação.

Validação pós-sincronização: TypeScript e build web aprovados; Android HTTP/contrato/cenários22/22 e PostgreSQL17.6 original21/21 +temporal17/17 aprovados. A suíte web completa terminou em1471 testes:1468 aprovados,1 falha herdada Windows acima e2 skips (guarda de host com menos de6GiB livres e pipeline ONNX CPU sintético opcional). Logo **a suíte integral não está aprovada**. Os skips não são testes Android omitidos. Nenhum arquivo de `android-agent`, `agent` ou migration existente foi alterado para resolver essa falha. O APK conserva a fonte0713; a sincronização acrescenta somente código principal herdado e integração backend/documentação revisada.
