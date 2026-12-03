# MonitorIA VIP Mosaico RC.7 · Gate 2

Base `9434e9e0196ac5f763803b233a38adab1f6ec6bc`, branch `codex/vip-mosaic-rc7`.

## Presença, imagem e diagnóstico

O [runtime local](../../tools/vip-mosaic-simulator/setup-runtime.mjs) inicia o heartbeat na abertura do servidor e confirma o vínculo usando a chave da instalação. Um pareamento bem-sucedido antecipa o próximo envio. O intervalo normal é de 10 segundos, com retentativas limitadas a um intervalo de 30 segundos. A presença é considerada recente por 45 segundos. O mesmo runtime fica ativo na bandeja quando a janela de configuração do Agent fecha.

O [processo de captura](../../tools/vip-mosaic-simulator/local-capture.mjs) fornece a imagem autorizada, a sequência e a geração da janela. O runtime confirma a autorização nativa antes e depois da codificação. A primeira imagem autorizada é enviada automaticamente, uma vez por geração. Uma solicitação de atualização pede um novo quadro. O Agent confirma o recebimento pelo identificador gravado no servidor. Se a resposta da gravação se perder, o heartbeat pode corroborar o mesmo identificador.

O [backend](../../src/lib/vip-mosaic-setup-transport.ts) verifica a assinatura Ed25519, o nonce, a identidade, o SHA-256, a decodificação JPEG, as dimensões de até 960 × 540 e o limite de 256 KiB. A autorização de configuração é independente da operacional. O heartbeat não atualiza o estado do Agent Standard e não chama o pipeline de IA ou a publicação de evidências.

A [migration](../../supabase/migrations/20261203195400_vip_mosaic_setup_transport.sql) cria estado privado e idempotente por instalação. O JPEG fica na linha privada para confirmação atômica e expira para leitura em cinco minutos. O cron de operações, que roda a cada cinco minutos, limpa as imagens expiradas e os nonces. Uma nova geração invalida a imagem anterior quando o Agent informa o novo estado. A consulta e o envio reavaliam as permissões do piloto. A tabela de nonces é exclusiva do transporte VIP e usa uma janela de retenção de quatro minutos. Somente o papel de serviço tem acesso direto às tabelas e funções.

Os diagnósticos registram a idade da última imagem, a última interrupção, recuperação, falhas de captura e entrega, etapa de inicialização, revisão solicitada e aplicada, contadores operacionais, CPU, memória e espaço livre. Em caso de falha antes do início do monitor, o próximo heartbeat ainda entrega o código específico. Os diagnósticos operacionais por grupo da RC.6 continuam no contrato existente.

## Contratos para o Gate 3

| Rota | Contrato |
| --- | --- |
| `POST /api/agent/vip-mosaic/setup` com `report` | Prova assinada pela instalação. Retorna `paired`, `previewAllowed`, `requestId` pendente e o `previewId` armazenado. Presença funciona sem grupo, captura ou trial. |
| `POST /api/agent/vip-mosaic/setup` com `preview` | Prova assinada e JPEG ligado à origem atual, opcionalmente com `requestId`. Retorna `previewId` e `receivedAt` após o commit no banco. O pedido expira em dois minutos e é consumido ao aceitar a imagem. |
| `GET /api/vip/mosaic/setup?installation=<uuid>` | Sessão autenticada, organização selecionada e papel de proprietário ou administrador. Retorna presença, diagnóstico e metadados de imagem sem incluir o JPEG. Continua exibindo presença após expirar a autorização de configuração. |
| `GET /api/vip/mosaic/setup?installation=<uuid>&image=1` | Mesmo escopo de sessão e organização, com autorização de configuração vigente. Retorna JPEG sem cache e identificador no cabeçalho `X-MonitorIA-Preview`. |
| `POST /api/vip/mosaic/setup?installation=<uuid>` | Mesmo escopo e validação de origem HTTP. Solicita nova imagem. Retorna `requestId` quando aceita. O limite é de uma solicitação a cada 15 segundos por instalação. |

O editor pode usar o ID da imagem para detectar que recebeu uma nova prévia. A comunicação é por instalação e o contrato não codifica quantidade de câmeras. A prévia corrente é de uma janela por instalação. O Gate 3 deve consumir essas rotas no onboarding. A distribuição do mapa, a aplicação de revisões remotas e as alterações nos limites comerciais pertencem aos gates posteriores.

O [editor local de laboratório](../../tools/vip-mosaic-simulator/group-editor.ts) envia geração e sequência da prévia junto com o mapa. O servidor conserva essa referência da revisão confirmada. O início avalia imagem recente da mesma janela contra a referência, enquanto o backend confirma a revisão vigente. Troca de canal, geometria divergente ou autorização revogada impedem o início. A referência em memória dura a sessão autorizada. Após reinício, o mapa salvo permanece e a escolha da janela e a reconfirmação seguem o fluxo do Gate 1.

## Validação reproduzível

```sh
bash scripts/validate-vip-mosaic-gate2.sh /tmp/monitoria-gate2-evidencias
node --import tsx --test test/vip-mosaic*.test.ts test/vip-mosaic-desktop-session.test.mjs
node test/vip-mosaic-desktop-browser.mjs
```

O laboratório integrado usa HTTP real, as funções de produção de assinatura e de API, Supabase JS, PostgREST e PostgreSQL 17 descartável. O vídeo é gerado pelo FFmpeg e entra no leitor de capturas como quadros BGRA com o protocolo do processo nativo. A autenticação da sessão web é provida pela fixture. São conferidos o pareamento assinado pré-trial, o heartbeat sem grupos nem navegador, o JPEG recebido pelo endpoint autenticado, o refresh, a perda de resposta após commit, a interrupção de rede e captura, o bloqueio operacional pré-trial, expiração, revogação, adulteração, replay, isolamento de organização, limpeza e preservação de dados RC.6. O relatório testa a ausência de chamadas operacionais e de registros de uso de IA.

A validação Chromium abre e testa o desktop empacotado no Linux. Captura Windows Graphics Capture, bandeja e DPAPI reais ficam para homologação Windows. A abertura da prévia no onboarding será validada quando o Gate 3 consumir a API. O laboratório aplica a cadeia VIP necessária em um esquema reduzido e descartável, sem operar a base de produção.

## Arquivos da entrega

| Área | Arquivos |
| --- | --- |
| Agent | `agent/native/vip-mosaic/capture-preview.cpp`, `agent/src/vip-mosaic/{desktop-monitor,installation,setup-contract,windows-onboarding}.ts` |
| Runtime e editor local | `tools/vip-mosaic-simulator/{desktop-session,local-capture,server,setup-runtime}.mjs`, `{local-capture,setup-runtime}.d.mts`, `{desktop,group-editor}.ts` |
| Backend | `app/api/agent/vip-mosaic/{pairing-status,setup}/route.ts`, `app/api/vip/mosaic/setup/route.ts`, `app/api/cron/operations/route.ts`, `src/lib/vip-mosaic-setup-transport.ts` |
| Banco | `supabase/migrations/20261203195400_vip_mosaic_setup_transport.sql` |
| Validação | `scripts/validate-vip-mosaic-gate2.sh`, `test/support/vip-mosaic-database.ts`, `test/vip-mosaic-{fixed-capture,setup-transport,verified-capture}.test.ts` |
