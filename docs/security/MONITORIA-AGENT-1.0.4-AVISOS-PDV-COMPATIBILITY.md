# MonitorIA Agent 1.0.4 — gate de compatibilidade com Avisos, Pesquisa IA e PDV Legal

> Situação: PR #68 DRAFT, branch `feature/agent-v104-hardening`. Inspeção cruzada do código em 18/10/2026. Este documento não ativa regra, canal, integração, worker, envio, cobrança, migração ou instalador.

## Decisão de arquitetura: Agent captura, backend interpreta e comunica

O Agent 1.0.4 **não** deve incorporar OneSignal, WhatsApp/Meta, SMS/APIBrasil, tokens de PDV Legal, consulta de cupons, operações financeiras, templates ou créditos. A camada local só precisa preservar RTSP, identificação de câmera, timestamps, sessões, métricas operacionais, JPEGs e clipes, com retries idempotentes e PoP quando inscrito. A operação comercial continua sujeita a autorização, RLS e consentimento no backend. Nunca colocar segredos de fornecedores no binário instalável.

### 1. Avisos

- O código backend `src/avisos/rule-catalog.ts`, `src/avisos/rules-data.ts`, `app/api/cron/avisos/route.ts` usa `intelligent_alerts` (análises backend) e `operational_alerts` (saúde/disponibilidade). Não espera chamada direta de Push/SMS/WhatsApp pelo Agent.
- Fontes operacionais relevantes: `camera_offline`, `agent_offline`, `storage_pressure`, `clip_failing`, `analysis_failing`; inteligência: `restricted_access`, `process_incomplete`, `object_removed`, `session_long`, etc. A presença no catálogo **não comprova** que todos os eventos dispararam corretamente em produção.
- Contrato local obrigatório: heartbeat (versão correta, `queuedEvents`, `eventsSentTotal`, reconexões e saúde), status de câmera, sessão, evento com `eventId` imutável/cameraId/horários e evidências intactas. A fila não pode apagar eventos diante de 401 temporário, timeout, perda de rede ou ACK incerto.
- A 1.0.4 agora reporta `version=1.0.4` no heartbeat e `metadata.agentVersion=1.0.4` nas sessões, mesmo se a primeira inscrição de PoP estiver pendente. O Core 1.0.3 congelado mantém seus formatos. Não modificar número de eventos ou tipo de alerta simplesmente porque houve upgrade.
- Contrato fora do Agent: permissões Push por domínio Standard/VIP e TWA Play Store, SMS/WhatsApp Meta, consentimento, anti-duplicata, checkout/créditos, ACK e evidências com acesso autenticado continuam sob responsabilidade do servidor/app. Evitar alegar que o upgrade local resolve erro de inscrição OneSignal no celular.

### 2. Pesquisa IA

- Eventos v2 são enviados de maneira durável como JSON com `eventId`, `sessionId`, `startedAt`, `endedAt`, `localMetrics` e quadros selecionados `frames`, incluindo JPEG codificado e contexto da câmera no backend.
- A 1.0.4 não introduz novo parser de data ou classificação de criança no computador. Filtro de período, multiseleção de câmeras, estrutura `apparentAgeGroup` e revisão de classificações estão no contrato da pesquisa/análise do servidor. Captura e metadados devem continuar observáveis no mesmo `eventId`.

### 3. PDV Legal / Dreams Food — PR #34 independente e DRAFT

- `feature/pdvlegal-conferencia-inteligente` / PR #34: card Integrações, vínculo câmera/filial/terminal/zona e normalização/sync/conciliação **em preparação, gates OFF**, sem credenciais reais, worker ativo ou detector visual automático homologado.
- Piloto planejado: Dreams Food, filial **Ideal Life**, dois terminais. Não confundir com outra filial; IDs de filial e terminais ainda precisam ser homologados com fornecedor.
- A credencial de PDV é da conta/matriz e NÃO garante permissão somente leitura no fornecedor; a allowlist local de operações autorizadas deve ficar exclusivamente no backend. Sem tokens no Agent, APK, navegador ou logs.
- Conciliação requer *filial + terminal + relógio/câmera + sessão/cupom* com tempo explícito (UTC/offset). `VisualCheckout.clockOffsetSeconds` depende de calibração real de relógios: timestamp correto na imagem/evento **não significa** precisão do relógio da câmera/totem ou do PDV. Não assumir fuso, não criar divergência por aproximação temporal ambígua.
- **Limite crítico:** os 1–4 JPEGs dos eventos existentes não substituem rastreamento contínuo de produtos. O detector de trajetórias e a filmagem do balcão de conferência precisam de solução e QA próprios na PR #34 (ou workstream visual autorizado); não alegar contagem automática de produtos apenas porque a v1.0.4 compila.
- Eventos originais capturados antes de queda de rede devem conservar `startedAt`/`endedAt`, sem substituição pela hora de upload. Clipes com URL assinada vão diretamente ao storage; credenciais PoP/bearer do Agent nunca devem ser anexadas às URLs de storage.
- Avisos de divergência PDV só poderão ser adicionados depois de homologar detector, contrato PDV, política de evidência e regras/consentimento do sistema Avisos. Não misturar a PR #34 com a PR #68 nem publicar a integração como parte do upgrade do Agent.

## Gates automáticos adicionados na PR #68

1. `test/agent-0104-avisos-pdv-compat.test.ts`: heartbeat v1.0.4 mesmo com PoP ainda pendente; versão verdadeira na sessão; preservação de métricas operacionais, câmera e campos do evento v2; sem segredos/provedores no runtime.
2. `test/agent-0104-evidence-compat.test.ts`: dois JPEGs de câmeras distintas transportados sem alteração de bytes e com prova válida; upload MP4 por URL assinada continua sem bearer/prova PoP do Agent.
3. `test/agent-0104-two-camera-offline.test.ts`: fila com duas câmeras, interrupção de API, reabertura/reinício, hashes JPEG preservados e remoção só após ACK.
4. Gates existentes de compilação e upgrades reais Linux x64/arm64, Windows 24/7 e Store Desktop, mais regressões de 1.0.3.
5. Regressões e ensaios de backend independentes continuam necessários: evento real → `intelligent_alerts`/`operational_alerts` → regra ativa → consentimento → um único aviso → evidência autenticada → ACK/cobrança exata; piloto PDV precisa detector real, dados API autorizados, identificação inequívoca de filial/terminal e relógios medidos.

## Bloqueio para publicação

A aprovação dos testes de compatibilidade não é prova de entrega SMS/WhatsApp/Push ou de contagem automática PDV. Preservar flags de envio e integração como estão, não acionar provedores e não gerar notificações/cobranças de teste sem autorização. A PR #68 continua DRAFT; não executar release/merge/deploy de Agent e não modificar OneSignal/API Brasil/Meta/PDV Legal sem uma solicitação distinta.
