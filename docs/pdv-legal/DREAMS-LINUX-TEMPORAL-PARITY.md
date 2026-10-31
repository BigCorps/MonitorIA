# Linux 1.0.6 Integrações — piloto PDV, sem ativação

## Escopo e limites

PR115 continua o mesmo `index-v106-pdv-pilot.ts` e `agent/src/integrations/` do Windows. O Core compartilhado recebeu suporte condicionado ao Linux; os canais e instaladores Windows/Android e o instalador comum permanecem intactos. O plano comum Intensive permanece com **até4 imagens por acontecimento**; a amostragem PDV tem **até64 por sequência**, não64 por acontecimento comum nem garantia de64 para qualquer imagem. JPEGs somados acima de2.5MiB são rejeitados, não apresentados como evidência completa. Não há chamada de IA por quadro no dispositivo.

O binário é diagnóstico: `pdv-pilot-info` informa `diagnosticOnly=true`, `productionReconciliationReady=false`, temporal/activity habilitados localmente e timing experimental OFF. Cada câmera ainda exige capability autenticada, membership/entitlement, terminal/zona/perfil vigente e autorização no servidor. Câmera online ou coincidência de horário não provam compra, produto/SKU, contagem, pagamento ou divergência fiscal.

**Destinatário:** homologação restrita Ubuntu x64 da MonitorIA Cloud. Não instalar automaticamente na VM. Não ativar processamento, cobrança, vendas ou conciliação. Nenhum vídeo/credencial de cliente integra o pacote.

## Dependências, pacote e integridade

- Node22 e Bun1.3.14 baseline para compilar; o pacote executável não exige Node/Bun na VM.
- FFmpeg/FFprobe e todas as `lib/` reutilizados, sem alteração, do Linux oficial1.0.6. Origem: `https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6/monitoria-agent-linux-x64.tar.gz`.
- Archive fixado SHA256 `13dce23be54e890d407a36b1cce84b7e17075a11db3d0704fc9d990cb3a5724e`. O manifesto Ed25519 dessa release foi verificado contra a fingerprint SPKI canônica `2e0c9b2eb9fce9cdc29e278f7f519d48d517fff7140d80c9a8cb649226574eff`.
- Mesmas dependências FFmpeg LGPL/OpenH264 da distribuição comum; licenças/origem acompanham o pacote. O build não publica nem sobrescreve a release oficial.
- Entrega: archive `monitoria-agent-pdv-linux-x64-1.0.6-<source12>.tar.gz`, manifesto com commit/inventário e `SHA256SUMS.txt`. SHA256 é integridade, **não uma nova assinatura de identidade**; obter o hash por canal autorizado e manter o download privado. Nenhuma chave temporária de distribuição é criada.
- `verify.py` confere inventário, modes, hashes, links internos, variante/autoteste e os executáveis FFmpeg/FFprobe. Não aceitar arquivos extras ou substituir binários depois da verificação.

## Compilação reproduzível, fora da VM

```bash
npm ci
# Node22/Bun1.3.14 no PATH. Fixture RTSP sintético MediaMTX1.21.3:
# tar.gz SHA256 0a2ea7eba96023631efa1bea7804823a9145b043b6646a8a05798d4ac24ed635
export MONITORIA_SYNTHETIC_RTSP_SERVER=/caminho/verificado/mediamtx
bash scripts/pdv/build-linux-diagnostic-pilot.sh
(cd dist/pdv-linux-preview && sha256sum --check SHA256SUMS.txt)
```

O build exige fonte versionada, Linuxx64, versões fixadas, pacote-base fixado e fixture explícito. O workflow `.github/workflows/build-linux-pdv-preview.yml` é **somente manual**, aceita SHA exato da branch, exige reconhecimento de custos e repositório privado. Não executa Windows/Android/Vercel. Preserva artifact privado por7dias e, opcionalmente, draft prerelease privado separado; não muda `agent-v1.0.6`, Store, banner ou downloads públicos. Não usa segredos comerciais ou credenciais administrativas. Sem merge na main, usar a workflow já registrada `Validate or build signed PDV diagnostic pilot`, selecionar a branch `feature/dreams-pdv-linux-temporal-parity`, informar SHA exato e reconhecer custos. O job Linux delega à nova workflow reutilizável; os jobs Windows continuam com suas condições originais e não executam nessa branch. `publish_draft=true` preserva uma prerelease privada Linux separada (manifesto SHA256, sem alegar nova assinatura de código). Não executar se Actions/billing/storage estiverem bloqueados.

## Atualização controlada — executar apenas após aprovação operacional

Pré-requisitos: Ubuntu x64 com systemd, Python3, usuário `monitoria`, Agent comum1.0.6 conhecido instalado e respondendo, pelo menos2GiB livres para preparação, snapshot/backup recuperável e janela aprovada. O instalador não faz primeira instalação ou pareamento: preserva os existentes. Não substitui Core de origem desconhecida.

```bash
sha256sum --check SHA256SUMS.txt
# EXTRAIR somente o archive cujo hash foi conferido, numa pasta privada de preparo.
tar xzf monitoria-agent-pdv-linux-x64-1.0.6-<source12>.tar.gz
cd monitoria-agent-pdv-linux-x64-1.0.6-<source12>
python3 install.py --check                      # sem alterações no serviço
sudo python3 install.py --upgrade --acknowledge-pilot
sudo systemctl is-active monitoria-agent.service
sudo runuser -u monitoria -- /opt/monitoria/monitoria-agent pdv-pilot-info
sudo runuser -u monitoria -- /opt/monitoria/monitoria-agent pdv-pilot-readiness
```

`readiness` pode retornar2 com a variante correta e gates bloqueados. O instalador valida a **variante efetivamente executada pelo serviço** via IPC antes de concluir, não só um arquivo no disco. Mantém `/var/lib/monitoria` e extras do diretório de aplicação, usa lock exclusivo, staging e snapshot privado root-only durável em `/var/lib/monitoria-pdv-upgrades`. Não loga tokens, RTSP ou configurações. Backups contêm material operacional privado: nunca anexar a issue/PR ou compartilhar publicamente.

## Rollback para o Linux comum1.0.6

```bash
# Do mesmo pacote verificado, inclusive se o serviço piloto estiver parado/quebrado:
sudo python3 install.py --rollback --acknowledge-pilot
sudo systemctl is-active monitoria-agent.service
sudo runuser -u monitoria -- /opt/monitoria/monitoria-agent status
```

Restaura o snapshot original do binário/FFmpeg/unit comuns; não roda uninstall nem apaga pareamento, identidade, câmeras ou filas. Falha de start/readiness no upgrade dispara recuperação automática e preserva backup se ela não terminar. O operador deve manter o pacote/manifesto até encerrar homologação. A fila PDV retida fica inativa no Core comum; reconciliar sua retenção de privacidade antes de ampliar o piloto, sem tratá-la como enviada. Não restaurar snapshots antigos do diretório de dados por cima de filas recentes.

## Recursos e falhas

- Unit piloto: CPUQuota150% (=1.5core lógico), MemoryHigh768MiB/MemoryMax1GiB, TasksMax128, prioridade10/I/Oidle; FFmpeg/FFprobe fixados por caminho, dados0700, UMask0077 e hardening systemd. **Esses limites atingem todo o serviço**, inclusive o monitoramento comum; não são desempenho homologado da Cloud.
- Core reutilizado: até4 observadores autorizados, um build em andamento/um pendente, no máximo12 janelas por câmera/hora, intervalo mínimo60s; raw/activity reaproveitam um decoder. A janela não comprova compra inteira e interrompe continuidade em gap/troca de perfil/reconexão.
- Outbox compartilhada existente: até50itens/500MiB, clipe100MiB, TTL24h, até8tentativas com backoff. Expiração/limite de tentativas pode remover trabalho não confirmado; não prometer entrega ilimitada até ACK. Há idempotência e revalidação de autorização, mas não afirmar aceite remoto sem recibo real. Nenhuma exceção Linux enfraquece essas políticas.
- Disco insuficiente impede upgrade; orçamento global de vídeo e fila aplicam backpressure. Nenhuma nova chamada paga foi executada. Capacidade, latência/custo reais e convivência24h com a carga atual da VM exigem homologação posterior.

## Dreams Foods: duas zonas independentes

Zona 1/PDV direito/IDEAL/`FC77706E2048`; zona 2/PDV esquerdo/LIFE/`8CFE728B0857`. O contrato `integrationCaptures` da main permite autorizações por câmera, zona e terminal. No Linux, observadores e filas mantêm essas identidades separadas e compartilham o decoder e o orçamento da câmera. O retry revalida a autorização correspondente. Revogação, perfil inválido ou regiões conflitantes exigem comportamento restritivo; a configuração real deve ser revalidada antes de qualquer ativação.

Uma transferência visual entre zonas **não é associada a uma venda por horário ou posição**. Ainda falta um contrato homologado de identidade visual para provar continuidade e contagem entre zonas: operações ambíguas permanecem inconclusivas. A correção de backend proposta é separada e depende de revisão e instalação autorizada. Os polígonos do piloto não foram alterados.

Conexão TabletCloud pausada/ausência temporária de vendas não é divergência. Não habilitar conciliação por horário, nem tratar `isCancelado=true` como cancelamento integral. Relógios, cobertura, quantidade comparável e modelo permanecem gates separados.

## Evidências e estado da homologação

Resultados finais/commit/hash do pacote serão registrados na PR115 e no relatório da rodada. Testes usam somente mídia e arquivos sintéticos. Ubuntu em container com systemd é validação real de software, não homologação na VM de produção ou nas imagens/PDV Dreams Foods. Nenhuma mídia real autorizada foi disponibilizada a este runtime; não acessar câmeras para substituí-la.
