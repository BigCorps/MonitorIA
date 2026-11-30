# SK-210 | Android PDV 0.2.24-private, code 26

Candidato com `applicationId` `cam.monitoria.agent.privatepilot`. O Android convencional continua em `0.3.1`, code 2. O PR inclui a base do [PR #242](https://github.com/BigCorps/MonitorIA/pull/242).

## Incidente de 29/11/2026

Último heartbeat às 18:32:19 BRT. O último registro indicava cinco falhas de envio, oito acontecimentos em fila, 1,09 GiB de disco livre, estado térmico 0, detector e supervisor ativos. Caixa, Intelbras e acesso remoto ficaram inacessíveis. A sessão voltou às 20:04:18 BRT e captura, acontecimentos, vendas, vídeos, análises e contagem visual voltaram a funcionar. Sem logcat, ANR ou bugreport desse intervalo, a causa física e o tipo de retomada seguem indeterminados.

## Política do candidato

| Cenário | Comportamento |
|---|---|
| WAN indisponível, câmera local acessível | Pausa da mídia, cancelamento do tráfego do Agent e preservação da fila. A lease vigente tem duração limitada e a captura continua pesando sobre codec, GPU e armazenamento. A captura offline não foi habilitada. |
| WAN acessível, câmera indisponível | Controle e envio de evidência já enfileirada continuam. RTSP tem reconexão de 15–300 s. O receptor RTMP local espera a publicação com o socket de escuta aberto e informa ausência de quadros ao backend. |
| WAN e câmera indisponíveis | Repouso e sondas autenticadas de 20/40/60/120/300 s. A manutenção de vídeo no repouso é espaçada e não reivindica pedidos. |
| Rede instável | Dois ciclos autenticados separados por pelo menos dez segundos. Mudança de rede invalida respostas antigas, preserva o backoff e exige nova sessão de captura. |
| Rede saudável com detector, decodificador ou finalização presos | Limite de espera por etapa, isolamento por looper e impedimento de abrir outro codec durante a liberação. O supervisor pode recuperar apenas o processo do Agent, com consentimento vigente e sob limites térmicos. |

O PDV usa um looper dedicado para abertura e liberação de mídia. Media3 usa esse looper proprietário. As tarefas de captura fiscal, finalização, controle, envio e vídeo têm concorrência limitada e prioridade de thread de fundo. A falta de câmera ou WAN mantém as sondas e o supervisor ativos. O watchdog distingue inatividade de trabalho ativo preso. A proteção de recursos suspende mídia pesada com CPU acima de 55% de um núcleo, RAM disponível abaixo de 512 MiB ou estado térmico 3 ou superior. A proteção crítica e os pisos de memória e disco continuam aplicáveis.

O upgrade direto de code 25 para 26 respeita o opt-in salvo de vídeo, recuperação, boot e comandos locais. A autorização do backend continua obrigatória e o aplicativo não ganha um novo gatilho ao substituir o pacote. No primeiro upgrade, o operador abre o Agent e confere pareamento e preferências. Pausa deliberada permanece desarmada.

## Recuperação de evidências

- Vendas fiscais são gravadas pelo ciclo fiscal em separado. O modo fiscal-only habilitado por `PDV_LEGAL_FISCAL_ONLY_ENABLED` permite importar com a câmera offline, sujeito ao escopo, pareamento e habilitação já existentes.
- A fila Android mantém o identificador e os bytes de cada evidência após o primeiro envio, inclusive após perda do ACK ou encerramento do processo. Eventos e evidências fiscais recentes têm prioridade. Clipes antigos são processados em baixa concorrência e, quando esgotados, marcados indisponíveis sem remover material já armazenado.
- O backend aceita a versão 23 e a 24 nos mesmos contratos de eventos, vendas e clipes. Comandos de recuperação para a 24 exigem a inclusão explícita da versão no heartbeat e no admin deste PR. A contagem visual independente mantém o contrato atual.
- Uma ingestão ordinária interrompida no backend antes de finalizar o recibo durável pode permanecer em `receiving`. A fila volta a tentar com backoff e acontecimentos novos usam IDs independentes. Um reparo de ingestões parciais exige controle de posse do recibo e reconciliação das imagens já gravadas.

## Critérios para homologação física

1. No SK-210 de bancada, testar WAN desligada por 5, 30 e 120 min com LAN ativa, perda simultânea, perda de câmera com WAN ativa e várias oscilações. Registrar a operação do fiscal durante a falha e as novas vendas e capturas após o retorno.
2. Repetir travamento injetado de detector e decoder, encerramento do processo e reboot. Confirmar nova sessão, ACKs e deduplicação. Observar logcat/ANR, descritores, arquivos temporários, CPU, RAM, disco e temperatura, inclusive com o fiscal ativo. O estado do watchdog sozinho não comprova retomada.
3. Validar a atualização assinada code 25 → 26 sem desinstalar. Conferir certificado, prefs, pareamento, estado armado e fila. Android Force Stop e bloqueios OEM/MDM têm regras próprias e precisam de conferência separada.
4. Só aprovar merge e instalação acompanhada depois de conferir os resultados, a compatibilidade do backend e o plano de reversão. O cenário WAN apenas não homologa a retomada de mídia nativa do SK-210.
