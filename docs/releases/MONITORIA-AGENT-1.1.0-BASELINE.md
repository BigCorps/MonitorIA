# MonitorIA Agent 1.1.0 — baseline oficial

Estado de 14/12/2026: consolidação de código-fonte. **Não é uma versão publicada nem homologação integral.**

## Fonte da verdade

- MonitorIA: desenvolvimento do Agent, backend, contratos, onboarding e integração de vendas na main. Baseline fiscal obrigatória: [PR #327](https://github.com/BigCorps/MonitorIA/pull/327), commit [`426171a6bc28974172364e526858d899a1f570ee`](https://github.com/BigCorps/MonitorIA/commit/426171a6bc28974172364e526858d899a1f570ee) (Syndata Hotfix 3.02). Todos os candidatos posteriores devem preservar esta correção.
- MonitorIA-Inference: main consolidada em [`ce8384d754f9181c60e905eeeb13343c714e6187`](https://github.com/BigCorps/MonitorIA-Inference/commit/ce8384d754f9181c60e905eeeb13343c714e6187), por merge da [PR #10](https://github.com/BigCorps/MonitorIA-Inference/pull/10). Inclui a linhagem operacional, a documentação da main anterior e a correção temporal da VM (`2d9b57f`). A árvore é idêntica à candidata consolidada `c57251b8`.
- MonitorIA-Downloads: distribuição e qualificação em runner GitHub Actions, a partir de SHAs fixados e acesso de leitura aos repositórios privados. [Workflow de qualificação do Inference](https://github.com/BigCorps/MonitorIA-Downloads/blob/main/.github/workflows/validate-inference-main-consolidation.yml). Não copiar código-fonte, logs privados, segredos ou artefatos não aprovados para o repositório público.

## Estado da homologação

A PR #10 foi integrada por autorização do proprietário para consolidar as mains antes das próximas etapas. A qualificação privada falhou antes de iniciar os testes; a tentativa no Downloads [49278518569](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/49278518569) chegou ao runner, mas a credencial de leitura existente não teve acesso ao Inference. Suíte integral, compatibilidade entre runtimes e pacotes continuam pendentes. Não declarar o Agent 1.1.0 publicado nem usar o merge como autorização de instalação ou ativação em produção.

PRs Inference #1 e #5 já constavam integradas; #2, #3, #4, #6, #7 e #8 foram encerradas após comprovar que suas HEADs são ancestrais da main. #9 e as demais branches com commits exclusivos são referências de revisão, não novas linhas oficiais de desenvolvimento. Preservar branches antigas quando referenciadas por rollback/homologação ou quando não estiver comprovada equivalência.

## Próximas etapas (executar sequencialmente)

1. Concluir qualificação da baseline do Inference pelo Downloads ou ambiente isolado autorizado. Fixar SHA e registrar resultado.
2. Integrar runtime e captura compartilhada ao Agent, YOLOX, rastreamento, perfis/zonas, OpenCLIP qualificado, Qwen seletivo e fiscal prioritário. Reaproveitar o código existente.
3. Gerenciador adaptativo de recursos: CPU/RAM/GPU/disco, isolamento de captura e integração fiscal, filas duráveis e limpeza segura após confirmação.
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
