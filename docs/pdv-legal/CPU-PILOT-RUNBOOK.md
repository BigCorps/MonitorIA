# Conferência visual local — Ideal Life 37766

Estado em 27/10/2026: **implementação experimental integrada ao painel por exportação/consulta local; piloto real NÃO homologado nem ativado**. Branch `work/pdv-conferencia-temporal`, início `60d0e39`; main inicial `a8859bd`. Não há migração nova, segredo configurado, deploy manual ou alteração do Agent 1.0.6.

## Caminho entregue

Na página existente de **Períodos → período**, organizações explicitamente autorizadas veem cobertura dos clipes e links privados existentes. O servidor autoriza a sessão por RLS antes de ler o vínculo filial/terminal/zona/perfil ativo. O export exige administrador com organização inequívoca, contém apenas vendas/itens minimizados do storage TabletCloud e referências de evidência; não contém credenciais nem URL assinada. Nenhuma chamada adicional ao fornecedor ou a Ling/Luna é feita.

O export é um **rascunho para operador**, não uma autorização nem uma entrada pronta: horários de clipe são os solicitados, direção precisa de verificação, desvio/incerteza dos relógios e semântica de unidades ficam bloqueados. `sessionWindowComplete=false`: fechamento do período não demonstra completude da API. Comparação final nunca é promovida pelo modelo genérico.

A fila local executa `MP4 → FFmpeg/PTS ordenados → YOLOX-nano/OpenCV CPU → associação IoU conservadora → motor de passagens existente → conciliação diagnóstica → relatório inconclusivo`. O relatório pode ser consultado no navegador no mesmo período; fica local, não altera análise salva, não dispara avisos e não é evidência autenticada pelo servidor. Escopo e conjunto de evidências precisam coincidir. Esta ponte manual não é um worker automático do TabletCloud/produção.

## Detector, licença e pesos

- Origem: [YOLOX oficial/Megvii](https://github.com/Megvii-BaseDetection/YOLOX), [licença Apache-2.0 do código](https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE), [release oficial](https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0).
- Candidato: `yolox_nano.onnx`, entrada 416×416, COCO 80 classes, BGR/CHW sem normalização, padding superior/esquerdo. SHA-256: `c789161ed43c8269fcd4e67c67eeeb4e80c622da2eb296a20bc6007bd18a0b7d`. Digest diferente é recusado.
- Os pesos não são incluídos no Git nem baixados automaticamente. A licença Apache-2.0 está no repositório; não foi encontrada declaração separada de licença dos binários/garantia dos direitos sobre os dados COCO. Confirmar termos aplicáveis ao peso e uso comercial antes de distribuição/homologação; não tratar licença do código como certificação irrestrita dos dados.
- Runtime local fixado em `scripts/pdv/requirements.txt`: OpenCV 4.12.0.88 (Apache-2.0) e NumPy 2.2.6 (BSD-3-Clause). Python/SQLite e GNU `timeout` são pré-requisitos de execução, não redistribuídos.
- O adaptador atual força CPU com duas threads. Futuro caminho GPU: mesmo ONNX, backend/target OpenCV CUDA ou ONNX Runtime, após homologação de precisão, fornecedores, memória e números. **GPU não foi implementada, medida ou homologada.**
- YOLOX COCO NÃO é detector homologado de produtos do catálogo Dreams Food: recall desconhecido, itens não reconhecidos podem ficar invisíveis, pessoa pode ocultar embalagem. Classes prováveis não são SKU. Pessoas são tratadas apenas como possíveis oclusores, sem identidade/biometria. Tracking IoU não é reidentificação; sobreposição, perda, baixa confiança ou candidatos múltiplos ficam inconclusivos.

## Execução reproduzível, local e explícita

Requer Linux/POSIX, Node 22, Python 3.10+, GNU `timeout`, FFmpeg/ffprobe. Windows precisa de ambiente Linux/WSL validado separadamente; não alterar instalador/Agent para esta POC.

```bash
npm ci --ignore-scripts
python -m pip install -r scripts/pdv/requirements.txt
mkdir -p work/pdv
curl -fL --proto '=https' -o work/pdv/yolox_nano.onnx \
  https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_nano.onnx
sha256sum work/pdv/yolox_nano.onnx
```

1. Confirmar autorização escrita para organização, Ideal Life 37766, terminal, câmera, zona e evidências. O manifesto é um arquivo local do operador; não concede acesso remoto.
2. No painel autorizado, exportar contexto e baixar os vídeos pelos links existentes. Não usar imagens de outros clientes ou gravações públicas. Ausência de clipe completo exige captura autorizada pelo equipamento local/NVR, separadamente; o Agent atual não é alterado.
3. Extrair o objeto `manifest` do export para `work/pdv/session.json`. Definir caminhos absolutos dos arquivos, hashes aprovados e **início real** do primeiro quadro após conferir PTS e origem; não copiar horário solicitado como se fosse observado. Conferir sentido/zona e sessōes adjacentes. Resolver fuso IANA e NTP/câmera/terminal/provedor, medindo offset e incerteza; default bloqueia inferência.
4. Reexportar vendas após publicação e cancelamentos. Não alterar `sessionWindowComplete`/`unitsComparable` sem evidência operacional: observar janela dos dois lados, checkpoint, atraso de publicação/offline e unidade comercial de cada linha. Alteração do conteúdo exige outro job ID; orçamento acumulado por sessão continua valendo.
5. Enfileirar e executar explicitamente:

```bash
python scripts/pdv/pilot_queue.py --db work/pdv/spool.sqlite enqueue --job session-v1 work/pdv/session.json
python scripts/pdv/pilot_queue.py --db work/pdv/spool.sqlite once --model work/pdv/yolox_nano.onnx
python scripts/pdv/pilot_queue.py --db work/pdv/spool.sqlite report --org UUID_ORGANIZACAO --job session-v1 > work/pdv/report.json
```

6. Consultar `report.json` no próprio período. O estado externo permanece inconclusivo, inclusive com números diagnósticos coincidentes. Usar os vídeos originais e revisão humana. Nenhum relatório acusa furto/fraude nem identifica SKU pelo cupom.

## Fila, limites, recuperação e consumo

SQLite WAL + `BEGIN IMMEDIATE`, `synchronous=FULL`, idempotência organização/job/hash, conflito de conteúdo, um processo ativo por banco, lease 150s e fencing na gravação. Até 100 jobs pendentes, três tentativas **somadas por organização/sessão** mesmo mudando job ID; reserva máxima de 360s por sessão. Processos têm supervisor GNU timeout independente do worker (120s por tentativa), encerramento de grupo e espera antes de retry; crash deixa reserva debitada e só permite novo claim após lease. Retentativa exponencial 2/4s; prazo vencido ou orçamento esgotado gera relatório inconclusivo. Relógio local deve estar sincronizado; SQLite/lease não é adequado a NFS/múltiplos hosts ou saltos do relógio.

Vídeo ≤100 MiB/310s por clipe; até 12 clipes/sessão de 30 minutos; 12.000 imagens, JPEG individual ≤1 MiB e total ≤64 MiB. Amostra de 250ms e lacuna máxima 500ms são parâmetros experimentais, não garantia de recall. Sobreposição com timestamps duplicados é recusada; ajustar recortes/timeline com revisão, não descartar silenciosamente imagens. Frames e cópia privada verificada do vídeo são temporários e removidos no processamento normal. Arquivos de fila/manifestações/relatórios têm criação restrita; a pasta local deve ser exclusiva do operador, em volume protegido, sem sincronização pública. Não há criptografia de disco implementada pelo spool. Remover dados locais após homologação conforme autorização/retenção; não há limpeza automática do SQLite, e não apagar ledger para contornar orçamento.

Métricas por inferência: imagens, wall time, CPU, pico RSS (Linux), runtime e hash do modelo. Ledger registra tentativas, reserva e tempo observado; um crash conserva a reserva, mas seu tempo real fica desconhecido. Zero chamadas de provedor e custo de provedor US$0 neste caminho; custo da CPU/energia/hosting é **desconhecido**, não zero. `computeCostUsd=null` até haver tarifa e base de medição acordadas. Não converter tokens em custo de CPU.

## Validação e bloqueios

Dez fixtures em `test/fixtures/pdv-visual-scenarios.ts`: 1 produto; 2 iguais; devolução; ocultação; abandono; API atrasada; cancelamento parcial; outro terminal; movimentos simultâneos; não identificável. São ground truths fornecidos, sem prova de acurácia de pixels. Testes PGlite existentes exercitam banco isolado, não Supabase de produção.

```bash
node --import tsx --test test/pdv-legal-*.test.ts
python -m unittest discover -s scripts/pdv -p 'test_*.py' -v
PDV_TEST_MODEL_PATH="$PWD/work/pdv/yolox_nano.onnx" node --import tsx --test test/pdv-legal-cpu-pipeline.test.ts
npm run check
```

O teste ONNX é explicitamente opt-in e usa vídeo sintético. Sem pesos, fica marcado skipped; não é homologação real. Nenhum build nativo ou web é necessário para esses testes.

Bloqueios reais desta sessão: não foram disponibilizados vídeo autorizado da Ideal Life, câmera conectada, credenciais de execução/consulta do piloto ou medições dos relógios. Portanto não foi possível inspecionar clipes reais nem afirmar cobertura da compra. Os metadados atuais registram janela solicitada e duração, não provam alinhamento absoluto/cobertura dos pixels de toda a compra. Falta modelo/dataset de produtos adequado, licença de distribuição do peso confirmada e homologação real; falta QA autenticado do painel e paridade com a produção. Export/consulta manual está implementado, mas não há envio automático de resultados ou contagem ativa em produção. Não promover como piloto funcional nem levar à main por esse critério.

Homologação mínima: gravar sob autorização os dez cenários completos em cada caixa/câmera; dois anotadores marcam unidades/retornos/oclusões/instantes sem ver o cupom; medir concordância, erro de contagem, recall por embalagem, trocas de ID, inconclusivos e custo em hardware alvo; confrontar depois com API real, pagamento, cancelamentos tardios e sessões vizinhas; fazer teste de queda/restart e retenção/isolamento. Definir e aprovar limiares de aceitação com o responsável antes de remover qualquer bloqueio. Ativação/migrations/secrets/permissões continuam exigindo autorização específica.

## Resultado medido nesta implementação

Ambiente Linux x86_64 virtualizado, Xeon Platinum 8573C, quota cgroup de 2 CPUs e 8 GiB; OpenCV com duas threads, Node 22.23.4 no teste integrado. Amostra **sintética** `testsrc` de cinco segundos, 640×360, 4 imagens/s; nenhuma imagem de cliente foi usada.

| Medição | Resultado |
|---|---:|
| Quadros processados pela fila | 20 |
| Tentativas | 1 |
| Inferência wall time | 1.278 ms |
| Inferência CPU acumulada | 2.194 ms |
| Pipeline na fila, incluindo preparação | 1.916 ms |
| Pico RSS do processo Python | 104.872 KiB (~102,4 MiB) |
| Reserva debitada por tentativa | 120.000 ms |
| Chamadas/custo de provedor | 0 / US$0 |
| Custo de execução | desconhecido (`null`) |

Um primeiro ensaio isolado sob carga concorrente levou 4.000 ms de wall time e 3.210 ms de CPU para as mesmas 20 imagens; esta variação não é benchmark de capacidade em hardware do cliente. Estes números não medem acurácia, número de câmeras suportadas, vídeo a 30 fps ou desempenho no computador do piloto.

Validação: suíte PDV em Node 22: 129 testes, 128 passaram e um teste ONNX opt-in foi marcado skipped na execução padrão. O opt-in executado separadamente passou nos dois testes, incluindo extração real de MP4 sintético e inferência real ONNX. Sete testes Python passaram, incluindo concorrência de quatro processos, fencing após reinício, prazo/orçamento, rejeição de campo extra antes de persistir, recuperação de manifesto legado inválido e timeout de grupo. TypeScript e `git diff --check` passaram. Revisão independente aplicada, com correções de autorização/erros e operação local. Não houve build, QA autenticado em câmera real nem teste de produção.

As páginas de documentação atuais do Supabase retornaram HTTP 403 pela política de rede do ambiente; foram preservados os padrões existentes do repositório e nenhuma mudança de SDK/schema/permissões foi introduzida. As consultas novas foram exercitadas com clientes simulados; a confirmação contra o banco real segue pendente.

## Integração persistente preparada (não ativada)

A fila PostgreSQL é separada do spool SQLite local. As migrations preparatórias
`20261027190220`, `20261027194524` e `20261028010751` não foram aplicadas por esta
implementação. A última armazena especificações imutáveis e resultados com métricas;
RLS/privilégios são exclusivos do serviço. `makeVisualStorage.enqueueSpec` recebe
somente especificação validada, sem caminhos locais ou prazo volátil no digest.
Ela exige confirmação confiável do início real de cada clipe; o export manual
com horários solicitados não fornece essa confirmação.

Um executor Linux pode chamar explicitamente:

```bash
node --import tsx scripts/pdv/visual-worker.ts
```

A entrada sai sem I/O quando `PDV_VISUAL_WORKER_ENABLED` não é `true`. Quando ligada
em ambiente autorizado, usa a organização piloto, inventário de terminais, chave
privilegiada server-side e `PDV_VISUAL_MODEL_PATH`. Revalida sessão, vínculo, zona,
perfil, direitos, capítulo, retenção e hash; baixa somente evidência privada do
Storage configurado; remove os arquivos temporários depois do processamento.
O processador é supervisionado e o resultado é persistido apenas com reserva
válida. O painel consulta resultados persistidos somente após autorizar a sessão
e o conjunto exato de evidências. Resultado continua experimental/inconclusivo.

Este comando é uma execução única. **Não há host provisionado, agendamento
contínuo ou produtor automático de especificações verificadas implementado.**
Não colocar chave de serviço no computador do cliente. A execução deve ficar em
host BigCorps controlado. Não ativar com base apenas na conexão do computador:
calibração, cobertura real, autorização, modelo e termos dos pesos continuam
pendentes. Os testes com adaptadores simulados não equivalem a download real,
QA autenticado, desempenho do host ou homologação da câmera.
