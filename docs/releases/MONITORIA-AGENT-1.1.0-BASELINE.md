# MonitorIA Agent 1.1.0 — baseline oficial

Estado de 15/12/2026: consolidação de código-fonte. **Não é uma versão publicada nem homologação integral.**

## Fonte da verdade

- MonitorIA: desenvolvimento do Agent, backend, contratos, onboarding e integração de vendas na main. Baseline fiscal obrigatória: [PR #327](https://github.com/BigCorps/MonitorIA/pull/327), commit [`426171a6bc28974172364e526858d899a1f570ee`](https://github.com/BigCorps/MonitorIA/commit/426171a6bc28974172364e526858d899a1f570ee) (Syndata Hotfix 3.02). Todos os candidatos posteriores devem preservar esta correção e a baseline de evidência fiscal `5a4e81542c13c506fb8a7e03f662192f91c37017`.
- MonitorIA-Inference: main consolidada em [`ce8384d754f9181c60e905eeeb13343c714e6187`](https://github.com/BigCorps/MonitorIA-Inference/commit/ce8384d754f9181c60e905eeeb13343c714e6187), por merge da [PR #10](https://github.com/BigCorps/MonitorIA-Inference/pull/10). Inclui a linhagem operacional, a documentação da main anterior e a correção temporal da VM (`2d9b57f`). A árvore é idêntica à candidata consolidada `c57251b8`.
- MonitorIA-Downloads: distribuição e qualificação em runner GitHub Actions, a partir de SHAs fixados e acesso de leitura aos repositórios privados. [Workflow de qualificação do Inference](https://github.com/BigCorps/MonitorIA-Downloads/blob/main/.github/workflows/validate-inference-main-consolidation.yml). Não copiar código-fonte, logs privados, segredos ou artefatos não aprovados para o repositório público.

## Estado da homologação

A PR #10 foi integrada por autorização do proprietário para consolidar as mains antes das próximas etapas. A qualificação privada falhou antes de iniciar os testes; a tentativa no Downloads [49278518569](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/49278518569) chegou ao runner, mas a credencial de leitura existente não teve acesso ao Inference. Suíte integral, compatibilidade entre runtimes e pacotes continuam pendentes. Não declarar o Agent 1.1.0 publicado nem usar o merge como autorização de instalação ou ativação em produção.

PRs Inference #1 e #5 já constavam integradas; #2, #3, #4, #6, #7 e #8 foram encerradas após comprovar que suas HEADs são ancestrais da main. #9 e as demais branches com commits exclusivos são referências de revisão, não novas linhas oficiais de desenvolvimento. Preservar branches antigas quando referenciadas por rollback/homologação ou quando não estiver comprovada equivalência.

## Próximas etapas (executar sequencialmente)

1. Concluir qualificação da baseline do Inference pelo Downloads ou ambiente isolado autorizado. Fixar SHA e registrar resultado.
2. Integrar runtime e captura compartilhada ao Agent, YOLOX, rastreamento, perfis/zonas, OpenCLIP qualificado, Qwen seletivo e fiscal prioritário. Reaproveitar o código existente. A preservação e recuperação das evidências fiscais é requisito transversal desde esta etapa; ver complemento abaixo.
3. Gerenciador adaptativo de recursos: CPU/RAM/GPU/disco, isolamento de captura e integração fiscal, filas duráveis, retenção adaptativa e limpeza segura após confirmação.
4. Scanner curto e interrompível: recomendações de capacidade convencional e fiscal (vendas/hora), sem limite artificial; proteger os recursos do computador e a operação do caixa.
5. Conexão automática à VM: reutilizar [CLOUD-SELF-SERVICE-HANDOFF](../operations/CLOUD-SELF-SERVICE-HANDOFF.md), provisionador e MediaMTX existentes. Autorizações específicas de autosserviço, vínculo exato de câmera/local/organização, RTMP/RTSP, capacidade e isolamento, primeiro quadro, recuperação, revogação e rollback. Preservar o caminho assistido para métodos não homologados e o onboarding local.
6. Preservar PDV Legal, Syndata, webhooks e futura importação Nextar; incorporar obrigatoriamente o Hotfix 3.02, upgrade fiscal não destrutivo, independência de serviços e telemetria de sincronização efetiva conforme seção abaixo; não migrar clientes ativos por conta própria. Fiscal V4: Qwen primeiro, Luna somente se necessário, terceira análise contextual somente se a segunda não confirmar; zero IA externa no novo fluxo convencional.
7. Qualificar os computadores de referência e Windows, Linux x64/ARM64, Microsoft Store; preservar identidade, credenciais, interface, atualização e rollback.
8. Gerar, assinar e distribuir somente pacotes homologados, com manifestos e hashes de ambos os SHAs de origem. Separar Store preparada, submetida, aprovada e publicada.

Não repetir benchmarks da VM sem motivo técnico. Operação da VM, Dreams Foods, desempenho fiscal e dimensionamento de 192 câmeras são frente separada; não reinstalar, reiniciar ou alterar clientes nesta etapa. Não alterar cobrança, planos, flags de produção ou versões públicas apenas para atingir a numeração 1.1.0.

## Complemento obrigatório — Syndata Hotfix 3.02

Fonte: [HOTFIX-3.02.md](../../pdv-connector/HOTFIX-3.02.md), PR #327 e commit acima. O incidente de 13/12 decorreu de UnicodeDecodeError em PEDITEM.DESCRICAO (charset NONE) da venda 16672, com conexão UTF8; impedia o avanço da página e cursor mesmo com Agent, Firebird e controle ativos. A recuperação inicial entregou 31 vendas acumuladas. O hotfix foi instalado no cliente em 14/12, com testes sintéticos locais e primeiro ciclo concluído; segundo o relato do proprietário, durou dois segundos. O documento de origem registra read=True, pending=0 e encoding_reviews=0, sem comprovar nova venda entregue ou novo erro real após a instalação.

### Bloqueio de publicação e preservação do código

- Usar a main atual, nunca caches ou fontes antigas de instaladores. Preservar `pdv-connector/syndata_queries.py`, `syndata_reader.py`, `windows_worker.py`, `windows_child.py`, `test_syndata_hotfix_302.py` e `HOTFIX-3.02.md` dessa pasta. Exigir ancestralidade do commit 426171a6 e verificar os arquivos efetivamente incorporados ao pacote, não apenas a versão informada. Alterações posteriores precisam de regressão aprovada.
- UTF-8 normal; somente em UnicodeDecodeError usar consulta OCTETS e decodificar UTF-8, depois Windows-1252, nas descrições de itens e pagamentos tratadas. Erro persistente nos detalhes de venda identificada deve ficar em module_review, com continuidade da página/cursor e recuperação autorizada. Preservar os limites de subprocessos de CPU/RAM/duração, logs sanitizados (512 KiB, três backups), leases, SQL somente leitura e deduplicação.
- Não publicar 1.1.0 com conector anterior a 3.02. A proteção não cobre falhas globais de conexão/autenticação/página de pedidos nem todos os charsets. Não alterar a análise visual Qwen/Luna, regras de compatibilidade e cancelamentos por consequência do hotfix.

### Atualização fiscal não destrutiva

- Preservar integralmente `C:\ProgramData\MonitorIA-PDV`, identity.bin, database.bin, pilot.bin, control.bin, SQLite e WAL/SHM quando existentes, cursor, ledger, fila/outbox, revisões, estado de reprocessamento, credenciais DPAPI, ACLs, conta `NT SERVICE\MonitorIAPdvPilot`, configurações de loja/terminal/câmera/zonas e instante original de ativação. Não solicitar novo pareamento nem resetar dados. Não copiar SQLite ativo como backup consistente; não restaurar SQLite antigo no rollback de código. Backup verificável dos arquivos substituídos e recuperação idempotente.
- MonitorIAAgent e MonitorIAPdvPilot continuam independentes. Atualização/falha fiscal não pode interromper captura, gravação e Inference. Preservar gerenciamento de inicialização pelo Agent, sem impor modo SCM uniforme. Bom Preço possui 3.02; não reinstalar ou alterar o cliente para testar. Usar instalação isolada representativa para comprovar upgrade e rollback.

### Saúde fiscal e revisão

- Antes de mudar APIs, inventariar os contratos existentes de controle, heartbeat e ingestão. Expor telemetria sanitizada: versão do conector, última consulta de banco bem-sucedida, última leitura fiscal concluída, última venda enviada/confirmada (distinguir tentativa de ACK), pendências/revisões, progresso/janela/cursor minimizado e falhas consecutivas. Segregar controle, captura e saúde fiscal; serviço ativo/control.bin recente não comprova sincronização.
- Alertas exigem sinais reais de falha/atraso e contexto de horário comercial; ausência de venda isolada não é incidente. Não expor credenciais, dados brutos de vendas ou descrições em logs/telemetria.
- O worker atual tenta revisão de codificação apenas depois de leitura bem-sucedida, sem pendências e com autorização. Testar starvation em movimento intenso e registros antigos; se necessário, promover política justa e limitada, sem roubar prioridade de entrega, duplicar vendas, alterar cursor indevidamente ou perder revisões. Não declarar resolvido sem teste.

### Aceitação obrigatória antes de distribuir

- [x] Regressão direcionada no Downloads: [run 49305222741](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/49305222741), source `0e63bcbe6b897153c359a09d8d2940b9369d2c0e`, Python 3.12, `python -B -m unittest test_syndata_hotfix_302 test_syndata test_module`: 22 testes, OK. Ancestralidade do hotfix e presença dos seis arquivos verificadas. Não equivale a teste de upgrade nativo, starvation sob carga, instalação ou homologação do Inference.
- [ ] Comprovar upgrade de instalação existente e rollback apenas de código; identidade/DPAPI/SQLite/estado persistente e serviços independentes, inclusive sobre 3.02.
- [ ] Comprovar leitura contínua diante de erro de codificação, recuperação, idempotência/deduplicação, fila de revisão sob carga e ausência de perda de vendas.
- [ ] Qualificar telemetria sanitizada e alertas contextualizados, sem alterações de clientes ativos.
- [ ] Verificar conteúdo efetivo do pacote e manifesto do build, baseline mínima 426171a6, assinatura e regressões. Não reusar pacotes anteriores como fonte do conector.
- [ ] Preservar as demais etapas de Windows, Linux, Store, Inference, scanner, descoberta, nuvem e integração fiscal; sem benchmarks repetidos e sem mudar a lógica visual.

As mudanças de runtime, monitoramento central e empacotamento continuam a ser implementadas e homologadas nas respectivas etapas. A inclusão desta seção é um requisito de engenharia, não comprovação desses gates.

### Entrada da etapa 2 — captura compartilhada

Inspeção inicial em 14/12: [PR #274](https://github.com/BigCorps/MonitorIA/pull/274), head `7047a49fd3729c757255d6e2df8916fd7240ed60`, possui quatro commits exclusivos e diverge em 340 commits da main fiscal/documental usada na qualificação. Reaproveitar somente alterações necessárias, adaptadas à main atual; não mesclar o piloto inteiro ou reinstalar seu executável. O piloto usa a timeline RTSP existente, quadros coloridos adaptativos, IPC autenticado e escopo máximo de duas câmeras. A entrada desktop 1.0.9 delega ao runtime v106, e o entrypoint fiscal v109 é independente. Integrar sem duplicar captura, preservar ambos os entrypoints e as identidades. Antes de alterar runtime, confrontar ainda PRs #324/#323, API de perfil e contrato de publicação da main; proteger o PDV 3.02. Nenhuma alteração de runtime da etapa 2 foi aplicada nesta rodada.


## Complemento obrigatório — preservação e recuperação de evidências fiscais (15/12/2026)

**Princípio:** primeiro preservar a evidência, depois enviar, confirmar e analisar. Uma falha posterior não pode invalidar mídia corretamente capturada; a garantia está sujeita a cobertura real, autorização, integridade, capacidade física e limites de retenção. Não completar artificialmente trechos ausentes.

### Fonte e incidente

Os cinco commits são ancestrais ou iguais à main inspecionada em `5a4e81542c13c506fb8a7e03f662192f91c37017`:

- `fee6a646c51b446e546e4933ba6f2c7841d6404f`: separar manutenção de solicitações vencidas e capturas novas.
- `18ff13091f5d5add1ff31ff7227661c47e969e77`: proteger segmentos antes da espera pelo FFmpeg e alternar prioridade.
- `a76a61aeb60775a591bc31e52e40c6dc3aeca3bf`: cache temporário de MP4.
- `6592f3cd33a2d93be8f0301055c1872994b62549`: manter vídeo durante confirmação ambígua.
- `5a4e81542c13c506fb8a7e03f662192f91c37017`: regressões de preservação no prebuild.

Consultar sempre os commits posteriores da main. Não reverter mudanças de outras frentes nem reutilizar versões antigas do runtime. Incidente relatado pelo proprietário: venda Bom Preço 16824, 15/12, atendimento 15h37–15h41, dois trechos sem evidência após cinco tentativas; reinício PostgreSQL, timeouts Vercel, fila de acontecimentos acima de 220 e lentidão estrutural, sem reconexão RTSP registrada. A causa exata dos segmentos ausentes NÃO foi comprovada. Não atribuir perda definitivamente ao backend ou à câmera.

### Inventário do código na baseline

- `agent/src/v102/timeline.ts`: seleção e proteção dos segmentos fiscais antes da aquisição do worker; alternância fiscal/comum, liberação em finally, prazo de espera de 30 s, buffer fiscal de aproximadamente 35 min. Há mecanismos persistentes de evidência comum; não assumir que os intervalos fiscais pendentes estejam protegidos persistentemente após restart.
- `agent/src/integrations/fiscal-clip-cache.ts`: até quatro MP4 por câmera, 45 min, 100 MiB por arquivo; identidade vinculada à solicitação/câmera/zona/loja/terminal/parte/intervalo, SHA-256, metadados locais sem URLs assinadas ou tokens; orçamento global existente e reserva de pelo menos 4 GiB ou 5% do volume. Cache é best effort: pode recusar armazenamento por quota ou espaço, expira por idade, e não constitui garantia de preservação ilimitada até ACK. Teto teórico de payload 400 MiB/câmera, mais arquivos temporários durante cópia e metadados; não confundir com consumo medido.
- `agent/src/integrations/sale-clip-worker.ts`: reaproveita cache válido, valida duração/cobertura, faz upload e miniatura em paralelo; tenta confirmação idempotente duas vezes e conserva cache se resposta ambígua. Ainda executa submitTemporal antes da confirmação; falha de upload/miniatura pode cair em erro genérico, e o flag uploaded é atribuído após ambos retornarem. Avaliar recuperação de upload parcial ou confirmado com miniatura falha, preservação de estado de entrega entre reinícios e prevenção de reenvio de IA.
- `src/pdv-legal/sale-clip-recovery.ts`: cinco tentativas normais, oito para MP4 já enviado, janela de recuperação de upload de 24h; cloud opt-in tem orçamento separado de oito tentativas sujeito à janela de origem de 35 min. 24h de recuperação de upload não implica autorização automática para captura local antiga. Compatibilizar backend, claims, URLs, retenção e retomada antes de ampliar cache.
- `app/api/agent/pdv/sale-clips/pending/route.ts`, `complete/route.ts`, recuperação de mídia já enviada e `package.json`: preservar manutenção separada da captura nova, escopo de organização/câmera e confirmação real. O prebuild inclui `test/agent-pdv-sale-clip-worker.test.ts` e `test/pdv-uploaded-video-recovery.test.ts`; isso não prova execução dos testes nem homologação física.

### Arquitetura e gates de implementação

1. Uma única timeline e arquitetura de recuperação, sem decodificadores extras, mecanismos concorrentes ou redução de critérios de duração/cobertura. Separar captura, preservação, montagem, upload, confirmação e IA em estados duráveis, com identidade imutável por venda/parte e autorização revalidada. Proteger intervalos fiscais conhecidos antes da fila FFmpeg; liberar reservas em cancelamento/erro/timeout; avaliar pinagem fiscal persistente reaproveitando a infraestrutura existente. Alternar com acontecimentos comuns, manter limites de concorrência e impedir starvation.
2. Preservar MP4 válido e íntegro até ACK efetivo dentro de política autorizada e capacidade disponível. Reabrir após restart; não remontar mídia válida; renovar URL/claim, confirmar idempotentemente e distinguir envio completo/miniatura/ACK ambíguo. Não declarar erro de captura por falha posterior; manter motivo original após tentativas. Não persistir segredos, não recuperar mídia revogada/fora de escopo. Quando não houver espaço ou expirar autorização, registrar perda/limitação real e não inventar evidência.
3. Gerenciador adaptativo: medir bitrate/bytes por câmera, disco livre, número de câmeras, idade/quantidade das solicitações e vendas conhecidas, API indisponível, CPU/RAM e fila; preservar seletivamente intervalos conhecidos, inclusive eventos comuns. Avaliar janela maior que 35 min somente quando viável e respeitando privacidade, política comercial e espaço. Harmonizar prazo de recuperação do backend com cache e segmentos; não elevar indiscriminadamente 45 min/4 arquivos/100 MiB nem tornar retenção ilimitada. Medir custo adicional de disco, cópia/hash e fila por equipamento, sem repetir benchmarks da VM.
4. Vídeo disponível após validação e confirmação, mesmo com IA pendente: status Processando, retomada automática e resultados intermediários duráveis. Evitar submissões externas duplicadas; preservar Qwen prioritário e até três etapas fiscais condicionais, compatível/divergência/revisar, múltiplos vídeos, perfis/zonas, regras de cancelamento e Hotfix Syndata 3.02. Não alterar modelos/prompts ou políticas visuais neste complemento.
5. Diagnóstico sanitizado por fase: segmentos indisponíveis, cobertura insuficiente, RTSP interrompido, sem novos quadros, FFmpeg falhou/prazo excedido, CPU/RAM/disco, upload, miniatura, confirmação, lease expirado e backend indisponível. Conservar causa original mesmo após tentativas esgotadas, separar fiscal de acontecimentos comuns.
6. Telemetria por câmera/host: último quadro, último segmento fechado, reconexões RTSP, janela real, remoções por expiração/pressão, MP4 preservados, aguardando envio/ACK, idade do pedido mais antigo, tempos de fila FFmpeg/montagem/upload/ACK, CPU/RAM/disco, último erro fiscal e recuperações automáticas. Integrar aos contratos existentes de saúde; distinguir câmera, host, rede, Agent e infraestrutura sem expor mídia, dados pessoais ou segredos.

### Matriz de homologação obrigatória (não marcar sem evidência)

| Caso | Evidência de aceitação |
|---|---|
| Supabase indisponível durante venda | Intervalo capturado preservado, solicitação tardia recuperada se cobertura autorizada disponível |
| Vercel indisponível durante envio | MP4 preservado, recuperação autorizada sem montagem repetida |
| Internet do cliente interrompida | Captura local continua, filas duráveis retomam |
| Câmera desconectada | Lacuna real sinalizada, sem preencher ou declarar cobertura integral |
| Reinício com vídeos pendentes | Estado/arquivos íntegros e elegíveis retomados |
| Upload concluído, ACK perdido | Mesmo identificador e conteúdo, confirmação idempotente, sem IA duplicada |
| Resposta duplicada | Sem duplicar evidência, vendas, análises ou cobrança |
| URLs expiradas | Renovação autorizada, reaproveitamento do arquivo |
| Venda multipartes | Todas as partes reais vinculadas, sem promover incompletude |
| Fila extensa de acontecimentos | Prioridade equilibrada e sem abandono de eventos comuns |
| CPU/RAM sob pressão | Limites preservados e diagnóstico de degradação |
| Disco próximo do limite | Respeito à reserva e orçamento, evidência prioritária preservada quando viável |
| Arquivo corrompido | SHA-256/integridade recusam arquivo, recuperação segura ou falha específica |
| Mudança de câmera/zona/autorização | Revalidar escopo, sem uso cruzado/revogação ignorada |
| IA indisponível | Vídeo confirmado acessível; Processando; sem chamadas redundantes |
| Normalização de infraestrutura | Retomar filas e confirmar arquivos reais sem duplicidade |

Rodar regressões unitárias existentes e testes reais isolados com FFmpeg e armazenamento, Windows e Linux; provar recuperação efetiva de bytes, duração, cobertura, identidade, confirmação e integridade, não só HTTP 200. Testes sintéticos não provam recuperação real dos 16 cenários. Registrar consumo adicional medido, arquivos alterados, SHAs, resultados, limitações e procedimento de upgrade/rollback. Preservar spool, metadados e SQLite/ledger fiscal durante upgrade; rollback de código sem restaurar estado antigo ou invalidar mídia pendente. Não instalar em clientes ativos antes da homologação.

### Ordem de trabalho

Aplicar este complemento transversalmente desde integração de captura do Inference, passando por gerenciador adaptativo e telemetria fiscal até qualificação nativa e publicação. Nenhum Agent 1.1.0 será distribuído sem os gates de evidência e do Hotfix 3.02. Nesta rodada, incorporação do requisito e inventário; alterações de runtime e homologação física ainda pendentes.


## Complemento obrigatório — eficiência de mídia e visão (Frigate + Scrypted)

Referências arquiteturais fornecidas pelo proprietário: [Frigate](https://github.com/blakeblackshear/frigate), [Scrypted](https://github.com/koush/scrypted), [Prebuffer Mixin](https://github.com/koush/scrypted/blob/main/plugins/prebuffer-mixin/src/main.ts), [MediaMTX](https://github.com/bluenviron/mediamtx). Não são dependências obrigatórias. Implementação própria; verificar licença por componente, versão e dependência antes de incorporar código, incluindo restrições comerciais do NVR. Não presumir licença uniforme.

### Sequência integrada às etapas existentes

1. Inventariar captura e consumidores atuais no Agent, Inference, MediaMTX, PDV, mosaico e live; identificar conexões, decodificações, transcodificações e cópias redundantes por câmera/perfil. Reutilizar benchmarks existentes; medir apenas lacunas e deltas necessários.
2. Compartilhar ingestão comprimida por câmera e perfil quando tecnicamente viável; reutilizar MediaMTX e timeline existentes, remux/pass-through sem transcodificação quando compatível. Uma origem por perfil, não impor duas conexões quando uma basta. Preservar fallback, timestamps, keyframes, isolamento e evidência original. Não criar parser próprio sem necessidade comprovada.
3. Descobrir capacidades e perfis ONVIF/RTSP/RTMP, canais DVR/NVR e adaptadores por fabricante (Intelbras, Hikvision, Dahua conforme modelos homologados). Contrato extensível de capacidades, sem alterar configuração da câmera automaticamente. Selecionar principal para gravação/evidência/Qwen sob demanda; secundário adequado para YOLOX/mosaico, menor resolução para movimento, quadro recente para miniaturas. Validar alinhamento temporal/espacial, cobertura e qualidade; fallback principal quando secundário insuficiente. Integrar à conexão automática à VM com autorização, provisionamento idempotente, primeiro quadro, reconexão, revogação e isolamento.
4. Otimizar decodificação e IPC: quadros YUV/luma quando apropriado, memória compartilhada limitada, evitar conversões e cópias redundantes; manter cores e qualidade necessárias para identificação visual e Qwen. Medir CPU, RAM, latência, cobertura e backpressure; não comprometer captura fiscal.
5. Sensores nativos ONVIF/fabricante como sinais auxiliares, movimento adaptativo OpenCV, regiões relevantes, objetos estacionários e YOLOX seletivo com tracking persistente. Manter amostragem periódica independente, redetecção e fallback para sensores indisponíveis ou incorretos; não suprimir eventos por ausência de movimento. Preservar zonas, jornadas, contagens, entradas/saídas, estoque e privacidade. Comparar mesmos vídeos com baseline, incluindo pessoas paradas, oclusão e objetos pequenos.
6. Avaliar OpenVINO CPU e quantização como backends opcionais do YOLOX, sem trocar modelo principal ou impor dependência. Comparar precisão, latência, throughput, RAM e compatibilidade de hardware/Windows/Linux; manter backend atual como fallback. Qwen seletivo e fiscal prioritário; sem IA externa adicional.
7. Avaliar pequeno prebuffer comprimido limitado por bytes/tempo e keyframes, somente se agregar valor ao buffer existente. Não substituir retenção persistente fiscal, não duplicar armazenamento sem justificativa. Integrar ao gerenciador adaptativo e aos 16 gates de recuperação já definidos.
8. Distribuir trabalhos entre hosts/VMs autorizados usando contratos existentes quando possíveis, identidade por host/organização, autenticação, leases, idempotência, quotas físicas, backpressure e retomada. Separar captura/YOLOX de Qwen quando útil, sem obrigar transferência contínua de vídeo, sem expor RTSP público, sem instalar cluster Scrypted. Dimensionamento e operação da VM ativa permanecem frente separada.
9. Live sob demanda: miniaturas recentes, WebRTC via MediaMTX quando adequado, HLS/fallback, encerramento de sessões inativas e mosaico econômico; preservar UI atual e autorização por câmera. Não iniciar 192 players automaticamente.
10. Diagnóstico e scanner: codec, resolução, FPS/bitrate real, keyframes, protocolo, perfis, sensores, conexões de origem, transcodificação, cobertura, reconexões, filas, CPU/RAM/disco e capacidade convencional/fiscal. Distinguir medido de estimado; recomendações sem limite artificial. Qualificar metas 24/64/192 com cenários representativos, sem repetir benchmark VM já validado nem confundir replay equivalente com streams reais.

### Gates e prioridades

- P0 antes de publicar: captura compartilhada sem regressão, preservação fiscal e Hotfix 3.02, isolamento, compatibilidade de contratos, upgrade/rollback e diagnóstico mínimo. Descoberta, seleção de perfil e otimizações somente habilitadas quando homologadas. P1: movimento/tracking, decodificação econômica, sensores, scanner e conexão automática; P2: OpenVINO/quantização, prebuffer adicional, distribuição multi-host e live avançado, condicionados a ganho comprovado. Não bloquear publicação por experimento sem benefício, mas não declarar funcionalidade pronta sem teste.
- Feature flags com defaults compatíveis, escopo por host/câmera/organização, rollback de código/configuração sem restaurar estado fiscal antigo. Não alterar clientes ativos, VM, modelos/prompts, JSONs/APIs incompatíveis, cobrança ou configuração física de câmeras sem autorização específica. Manter regras fiscais Qwen/Luna e evidência disponível antes da IA.
- Usar Ideal Life como referência de jornada/tracking, posto como referência 24h e Bom Preço como referência fiscal, inicialmente com evidências autorizadas/replay isolado; piloto ativo apenas após homologação e coordenação com a frente operacional.
- Registrar fonte/SHA, baseline comparável, CPU/RAM/disco/rede, conexões/decodificadores, latência, cobertura, precisão de contagens/eventos, falhas e recuperação. Nenhuma meta de 24/64/192 equivale a capacidade garantida; não repetir testes extensos sem necessidade.
- Estado: requisitos de arquitetura incorporados; auditoria detalhada dos componentes e implementação ainda pendentes. A execução Downloads 49632856583 falhou na verificação de acesso privado/ancestralidade antes do checkout; não executou regressões. Resolver acesso de leitura ou usar ambiente isolado autorizado, sem tornar fontes privadas públicas.

