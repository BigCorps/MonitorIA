# Piloto em Inference compartilhada

Este perfil prepara **uma nova dupla** da mesma unidade. A máquina mantém o firewall, o inventário e os serviços que já usa. O utilitário só gera uma pasta de revisão. A autorização na VM, a instalação e o teste em rede real são separados. A saída `manual_review` não libera o caixa.

## Capacidade do host

A partir de `infra/android-lite`, com a versão correspondente de `../cloud-assisted/cloudctl.py`, execute a leitura no host. Defina na sessão o UUID novo da rede em `NS`, as taxas máximas de caixa e entrada em kbps, o slot, a porta TCP e o crescimento previsto das demais cargas em GiB. Não inclua neste crescimento a expansão dos arquivos de loop montados, calculada pelo próprio diagnóstico. Considere as demais reservas, cópias do Agent, volumes desmontados e a área de trabalho da análise. Deixar a estimativa de fora mantém o diagnóstico incompleto.

```bash
python3 -IB inference.py check --kbps "$CAIXA" "$ENTRADA" --slot "$SLOT" --port "$PORTA" --namespace-id "$NS" --other-growth-gib "$EXTRA"
```

A leitura leva cerca de dez segundos. Código 3 indica bloqueio, 2 indica informação ausente e 0 encaminha para revisão. A janela de carga é o máximo de 1, 5 e 15 minutos dividido pelas CPUs disponíveis. Acima de 0,70 há bloqueio. O piloto também recusa perda de tempo de CPU pelo hipervisor de 10% ou mais durante a amostra. Trata-se de uma margem conservadora proposta para o piloto. Validar em horário de pico e investigar a contenção antes de aprovar o host. Uma medição curta na madrugada não comprova capacidade em horário de movimento.

O perfil só suporta a área de imagens no mesmo sistema de arquivos da raiz. Desconta a possível expansão das imagens montadas sobre a raiz uma única vez por inode, o crescimento adicional e a reserva do host de 24 GiB. O volume novo mantém o piso local do diário de 22 GiB mais 64 KiB, os diários, a área de trabalho e margens previstas em [PREFLIGHT.md](PREFLIGHT.md). O planejamento considera duas horas de cópias verificadas e mais duas de contingência para falhas de envio, uma hora de sobreposição e 35 minutos de extração. O R2 precisa preservar pelo menos 30 horas. Este dimensionamento não garante por si só cobertura nem inclui inferência pesada. Verificar o uso real da linha do tempo, inclusive originais protegidos pelo Agent. Nunca liberar originais para fazer a conta fechar.

A memória disponível deve comportar mais 1.024 MiB para o Agent, 192 MiB para o receptor e 512 MiB para o arquivo, além de 2 GiB livres. O serviço de arquivo recebe cota de meia CPU. As cotas não garantem vazão.

## Renderização fora da VM

Trabalhe com uma cópia privada de modo 0600. O perfil JSON tem estes campos obrigatórios.

| Campo | Conteúdo |
| --- | --- |
| `installation` | Uma linha do [inventário Lite](README.md), com `installationId` do namespace, `organizationId`, `networkSlot`, `storageGiB`, `agentRuntime`, `liteVisit`, `sources` e `backend` |
| `liteInstallationId` | UUID do acesso Android emitido pelo servidor, diferente do namespace |
| `siteId`, `agentId` | UUIDs da unidade e do Agent pareado |
| `r2Host` | Identificador da conta com 32 caracteres hexadecimais minúsculos seguido de `.r2.cloudflarestorage.com` |
| `r2Bucket` | Bucket exclusivo privado autorizado |
| `wanInterface` | Interface externa confirmada na VM |

No perfil da Inference, use `installation.agentRuntime` igual a `inference-lite-v106-a207218a`. O modelo de rede compartilhado da Cloud é reutilizado apenas na renderização. O Agent e o processo do arquivo usam o Node privado do piloto. A versão do Agent mostrada no painel não atesta a presença do diário. O perfil da Cloud continua com o executável anterior e validação própria.

Inclua exatamente os dois destinos HTTPS em `backend`, cada um com `host` e uma lista de IPv4 públicos aprovados em `addresses`. Os nomes devem ser `monitoria.cam` e o valor de `r2Host`. A única fonte é `push_android_lite`, protocolo `ml1` com `sourceId` e `ingressPort`. Informe `liteVisit.checkout`, `liteVisit.entrance` e `liteVisit.kbps` em ordem caixa, entrada. O perfil requer a dupla vinculada antes de subir o receptor. Usar `storageGiB` pelo menos igual a `minimumVolumeGiB` reportado. Não colocar segredos, hashes da chave de ativação ou senhas no perfil.

```bash
python3 -IB inference.py render --profile "$PERFIL" --out "$NOVA_PASTA"
```

O destino deve ser novo. As units e regras são candidatas. Nunca executar o bootstrap, o firewall ou o apply da Cloud na Inference. Nunca copiar uma árvore inteira por cima do host. Não são gerados inventário global, política SSH, alteração de sysctl, arquivo de autorização ou credencial.

## Revisão e preparo antes do acesso remoto

1. Com autorização, reservar uma rede privada e porta inéditas, conferir todos os inventários, endereços, usuários, portas locais e regras NAT inclusive conjuntos e intervalos. Conferir host, fuso, sincronização, DNS externo e certificado com Android. Usar nome DNS sem proxy HTTP, certificado confiável e TLS na porta exata. Não alterar o roteador da loja.
2. Revisar `network-review.json` com o administrador do host. São fragmentos para as cadeias IPv4 existentes, sem comando de aplicação. Exigir isolamento lateral e entrada e encaminhamento negados por padrão. Regras estritas para a interface dedicada precedem permissões genéricas. Validar somente a nova porta em DNAT da interface externa e saída HTTPS dos destinos privados autorizados. Validar política IPv6, inspeção por cgroup para limitar o arquivo aos endereços de R2 e persistência da política antes da rede. Se o firewall ou o provedor não admitir a mudança incremental, interromper. Não substituir ou reiniciar a configuração do host.
3. Preparar somente os caminhos novos, de propriedade administrativa, em pasta privada, sem links. Usar o usuário Linux exclusivo retornado por `cloudctl.linux_user(NS)`. Criar uma nova imagem ext4 no destino da unit de montagem, pré-alocar sem descarte durante formatação, proteger em modo 0600, sem redimensionar nem formatar uma imagem existente. Montar com as opções renderizadas e validar capacidade efetiva. Preparar o pareamento autorizado do novo Agent isolado e confirmar os IDs e a instalação. Não iniciar rotinas dos clientes atuais.
4. Conferir a versão aprovada e o hash do Agent, os marcadores do diário e de IPC e os recibos de FFmpeg e FFprobe. Ausência de suporte no executável fixado bloqueia o piloto. Não mudar o hash para aceitar um binário imprevisto. Confirmar Python 3.11+ no sistema. Usar uma distribuição Linux oficial do Node 22.13+ com SQLite e suporte para a arquitetura do host, em `/opt/monitoria-lite/node/bin/node`. Conferir a assinatura do manifesto da distribuição e a soma do pacote antes de extrair. Obter a soma do executável a partir dessa cópia confiável. Preservar o Node do sistema. Diretórios do piloto e executáveis ficam sob root, sem links e sem escrita por outros. O usuário exclusivo precisa de travessia nos diretórios, leitura dos módulos e execução do Node. Separar em `/opt/monitoria-lite` as cópias auditadas de `inference.py`, `cloudctl.py`, `preflight_vm.py`, `gateway.py`, `relay_rtsp.py`, `bind_camera.py`, o modelo `monitoria-lite@.service` e os módulos `agent.mjs` e `archive.mjs`. Verificar a integridade de todos os artefatos. Não substituir o controlador usado por outras instalações.
5. Preparar `gateway.json`, `archive.json` e o par TLS no diretório de credenciais da instalação protegido por root. Conferir canal, lente, papel, UUID, unidade, período autorizado e escopo restrito do R2. Testar gravação, integridade, recuperação de 30 horas, reinício, duplicação, lacunas e fila cheia em ambiente isolado. O teste da fila nunca autoriza remover os originais do Agent. Confirmar o funcionamento real dos consumidores após a recuperação e a rotina de expiração no bucket separado. O serviço de arquivo vê somente as origens em leitura e sua fila em escrita nesse volume.
6. Revisar as units completas com `systemd-analyze verify`. A revisão local separada fica em `/etc/monitoria-inference-lite/<NS>/approval.json`, root 0600. Deve conter `host` exato, `profileSha256` do arquivo renderizado, `archiveSha256` do módulo de arquivamento `archive.mjs`, `nodeSha256` do executável Node verificado, `otherGrowthGiB` e os atestados booleanos obrigatórios `networkIsolated`, `r2Restored30h`, `spoolRecoveryTested`, `peakApproved`, `pairAuthorized`, `clockVerified`, `journalContinuityVerified`. Esses atestados exigem evidência e autorização independente. Não criá-los enquanto houver pendências. A admissão repete verificações locais antes de criar a rede. Ela não comprova os atestados.
7. Após autorização de ativação, iniciar exclusivamente o novo target. Conferir coleta e armazenamento antes de pedir acesso remoto. Em sessão autorizada, selecionar o DVR local e validar os dois canais. A conferência usa IPC e uma amostra decodificada. Substituir `check` por `apply` apenas após conferir a associação de cada câmera e o teste de imagem.

```bash
ip netns exec "mc-$NS" /usr/bin/python3 -IB /opt/monitoria-lite/inference.py bind "$NS" "$CANAL" check
```

Verificar os dois fluxos, cobertura independente, fila sem lacunas, restauração, retomada no PDV e visita completa associada à unidade. Em caso de falha, pausar o acesso, parar apenas o target novo e retirar somente o encaminhamento aprovado da instalação. Não excluir filas, imagens ou evidências. Os originais protegidos e os prazos de retenção continuam sob responsabilidade dos respectivos serviços.

## Pacote local e arquivo privado

Na raiz da revisão aprovada, após instalar as dependências bloqueadas pelo projeto, criar uma pasta nova fora do repositório. Usar Node 22.13 ou superior com SQLite habilitado. Validar o manifesto contra a cópia preservada no ambiente de compilação. O pacote de teste contém um módulo do Agent gerado do ponto de entrada existente `agent/src/index-v106.ts` com esbuild 0.28.1 e identidade fixada em `inference.py`. Uma divergência exige revisão de fonte e nova qualificação. Não modificar o hash no host. Não estão incluídos Node, FFmpeg, FFprobe, dados de pareamento, chaves ou APK. A compilação de teste não publica uma versão nativa nem altera os Agents existentes.

```sh
destino=$(mktemp -d)/lite
./infra/android-lite/build-archive.sh "$destino"
(cd "$destino" && sha256sum -c SHA256SUMS)
python3 -IB infra/android-lite/smoke_inference.py "$destino/agent.mjs"
```

Rodar a prova apenas em bancada Linux isolada. Ela inicializa o serviço duas vezes em diretório temporário, confirma via IPC local que ainda não existe pareamento nem câmera, e encerra os processos. O diagnóstico de presença de Node não executa um Node desconhecido. Na admissão, a versão é consultada após a conferência do hash. A admissão e o vínculo também verificam o módulo do Agent. Registrar o novo pareamento por instalação após autorização. Nunca copiar o estado, a chave ou o IPC de um Agent em operação.

O arquivo `archive.json` fica no diretório privado da instalação, em UTF-8, com até 8 KiB, dono root, modo 0600, sem links. A unit projeta a credencial para o serviço. Preencher fora do Git e dos logs.

| Campo | Preenchimento |
| --- | --- |
| `enabled` | Verdadeiro apenas durante a autorização |
| `namespaceId`, `installationId` | UUID da rede e UUID do acesso Lite, nesta ordem |
| `organizationId`, `agentId`, `siteId` | Mesmos IDs da organização, do Agent e da unidade no perfil aprovado |
| `cameras` | Objeto com os UUIDs distintos em `CAIXA` e `GERAL` |
| `kbps` | Par de números inteiros, caixa e entrada, igual ao perfil |
| `fromMs`, `untilMs` | Instantes UTC em milissegundos. Preservar o início na renovação e limitar o fim ao período autorizado, no máximo 30 dias a partir da validação |
| `r2` | Objeto com `accountId`, `bucket`, `accessKeyId` e `secretAccessKey` de acesso S3 exclusivo do bucket privado |

O serviço cria objetos em `origens/v1/` e confere a leitura integral antes de aceitar a cópia. A janela lógica de restauração é de 30 horas. A expiração física depende de política própria do bucket, com margem sobre a janela e dentro do prazo aprovado. Nunca reutilizar um bucket de outro perfil. Preservar o índice SQLite com o volume. Perder o índice exige recuperação e nova conferência do vínculo. O arquivo não comprova sozinho o horário civil, a visita ou a venda.

A renovação do painel não renova a credencial local. Revalidar o perfil e reiniciar só o serviço de arquivo da instalação antes do vencimento após substituir a credencial. O serviço lê o arquivo no início. Para suspender de imediato, pausar o acesso no painel e parar o target isolado. Nunca depender de edição em disco para revogação imediata.

## Continuidade e aceite

- O diário da versão atual limita cada câmera a 64 MiB e 2.048 arquivos. Verificar o saldo, a taxa real de crescimento e o prazo autorizado antes de declarar `journalContinuityVerified`. Para operação contínua é indispensável homologar a rotação pelo produtor com continuidade da leitura. O serviço só lê a origem. Nunca apagar ou truncar o diário. Não usar o piloto como aprovação de gravação permanente.
- `LITE_JOURNAL_NEAR_CAPACITY` sinaliza 48 MiB ou 1.536 arquivos. `LITE_CAPTURE_STALE` indica mais de três minutos sem novo fechamento observado. `LITE_STORAGE_AT_RISK` pede revisão de espaço, fila ou vencimento. Investigar antes de renovar, preservar as pendências e marcar cobertura parcial.
- `LITE_PAIR_READBACK` registra a recuperação periódica de uma amostra dos dois canais. Conferir também toda a janela aprovada e a sincronização. Tratar uma lacuna, um canal trocado ou a ausência de prova fiscal como revisão pendente.
- Antes de agendar a sessão, validar com fonte sintética o percurso completo pela VM, certificado, autorização, reinício, fila, R2 via S3 e consumidor. Conferir o [mapa de destinos](ROUTING.md), a [assinatura interna](../../android-lite/SIGNING.md) e o [roteiro no aparelho](../../android-lite/README.md#uma-sessão-assistida). Depois, provar a visita real da entrada à saída e a venda no PDV correto, sem gravar segredos no atendimento.

## Recuperação para a revisão diária

A compilação gera `visit-worker.mjs` como biblioteca separada. Importar o módulo ou iniciar o arquivo de retenção não agenda revisões. O serviço fiscal privado precisa fornecer autorização atual por unidade, fechamento independente, índice dos pares aprovados, avaliações visuais e confirmação idempotente. A integração com esses serviços e a publicação no painel ainda dependem da validação conjunta. Nenhuma credencial fiscal vai para o Android.

- Em `liteVisitWorker`, reutilizar as análises já verificadas. Quando faltarem trechos, `readPair` admite apenas um par por vez. O índice confiável vincula a avaliação, a instalação, a janela de fechamentos e as duas sequências pelos resumos inicial e final e pela contagem. Tratar os segmentos como provisórios durante a leitura. Descartar o resultado parcial em caso de interrupção. Só `accept` pode confirmar a revisão privada.
- Ler primeiro a cópia local íntegra dentro da janela de duas horas e da contingência de mais duas horas. Fora dela, recuperar o objeto confirmado no R2 até o limite de 30 horas. A presença de segmentos em `LITE_SLOT_SUMMARY` por intervalos de cinco minutos é um diagnóstico. A cobertura civil independente das duas câmeras continua obrigatória. A autorização deve ser conferida localmente durante o processamento. Se a avaliação demorar, confirmar o progresso com `checkpoint` antes de 120 segundos. Após o vencimento, uma nova tentativa reaproveita a mesma chave.
- Cada leitura atual da TouchPay exige o vínculo da conta, revisão, unidade e caixa. Uma unidade sem vendas no dia inteiro permanece pendente enquanto a origem não distinguir de forma confiável um total zero de uma resposta sem dados. Uma visita sem venda compatível em um dia com outras vendas pode ser revisada sem atribuição automática de perda.
- Antes de retirar uma cópia redundante, a VM lê o objeto completo mais uma vez. A 1.586 kbps somados, essa conferência adicional transfere aproximadamente 17,13 GB por dia do R2 para a VM, fora da restauração diária e de novas tentativas. Considerar a banda dessa leitura e da conferência inicial ao dimensionar o host. Se o R2 confirmar ausência, reenfileirar a cópia íntegra sem sobrescrever objetos. Preservar a cópia em caso de erro de acesso ou divergência.

Para verificar o fluxo sem contas, vídeos nem rede externa, usar os testes sintéticos no ambiente de desenvolvimento.

```bash
node --import tsx --test test/lite-archive-retention.test.ts test/visit-daily-review.test.ts test/touchpay-client.test.ts
```
