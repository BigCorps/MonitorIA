# Avisos — OneSignal Web Push v16, fase 1

## Escopo da entrega

Seção compartilhada `/dashboard/avisos`, antes de Integrações, com tema Standard/VIP existente, consentimento e diagnóstico da inscrição deste navegador. Não há fila, worker de envio, campanhas, SMS/WhatsApp ativos, histórico fictício, consumo ou compra de créditos. `AVISOS_DELIVERY_ENABLED` é literalmente `false`; nenhuma variável habilita disparos nesta versão.

Os App IDs públicos são escolhidos exclusivamente por `window.location.origin` HTTPS exata:
- `https://monitoria.cam`: `1cb0d906-83af-45b4-9763-38e4cc01cf4e`.
- `https://vip.monitoria.cam`: `6857c8d2-8ed4-407c-962c-5ed295cebddd`.

Plano, projeto VIP, parâmetros, headers encaminhados, www, porta alternativa ou Preview não mudam essa seleção. Preview mostra configuração indisponível para Push real e não inicializa o SDK de produção. Não reutilizar App ID de produção em um domínio de teste incompatível.

## Consentimento e SDK

Carga sob demanda depois de clique e consentimento explícitos, ou recuperação de consentimento anterior validado pelo servidor e pelo cookie existente. Uma única Promise por janela protege script/init contra remount, StrictMode e HMR. A preparação não solicita permissão. Um segundo botão, com SDK já pronto, chama a API nativa Notification.requestPermission no próprio gesto, antes de esperar o lock entre abas; a inscrição OneSignal só pode acontecer depois do lock e da revalidação. Bell, slidedown automático, boas-vindas e auto-resubscribe estão desligados. Sequência oficial v16, comparada com `BigCorps/DesafIA/src/shared/notifications.js`: `setConsentRequired(true) → init({requiresUserPrivacyConsent:true}) → setConsentGiven(true)`. Não chamar `setConsentGiven(false/true)` antes de `init`; não acessar propriedades internas do SDK. O loader não concede consentimento: o controlador só o concede após ação explícita/contexto lembrado validado.

Antes de declarar inscrição verificada, conferir permissão, optedIn, Subscription ID, identidade da sessão e consistência do provedor via backend. Mudanças assíncronas invalidam a confirmação. Resultado ainda sem ID permanece pendente; não é sucesso simulado.

Preparação idempotente: mesmo alias, contexto autenticado e assinatura ativa mantêm optedIn; não repetir optOut/login/optIn nem pedir permissão. Identidade anterior é desativada antes de logout/login para a nova. Permissão nativa tem quatro estados: default, granted, denied, unsupported; nenhum deles sozinho comprova assinatura ou associação.

Recuperação: registro local v2 expira em até 30 dias e inclui alias opaco do dispositivo, origem, App ID e chave de contexto. Registro antigo/inválido não comprova consentimento. GET autenticado retorna alias somente com cookie de dispositivo existente; não cria cookie nem faz inscrição. Reload começa em revalidation_pending; compara registro com GET antes de carregar SDK. O caminho de recuperação não executa login, optIn ou requestPermission. Cookies/usuário/MFA/organização continuam validados no backend. Sem cookie ou com identidade diferente, limpar vínculo local; com flags OFF, não carregar SDK automaticamente.

Eventos: User.change, PushSubscription.change e Notifications.permissionChange têm registro único e remoção na limpeza; foco/visibilidade/pageshow/online e Auth revalidam contexto. Falhas de rede, timeout, 429/5xx deixam pendente sem optOut nem confirmação falsa. 401/403 e contexto incompatível exigem limpeza. Nenhum prompt automático. Verificações completas (GET + restauração/confirm) têm deadline de 5 s, cancelamento no descarte e proteção contra respostas antigas/StrictMode; eventos concorrentes rechecariam o contexto recente.

Cancelamento: geração invalida operações pendentes; optOut → logout → consentimento false; unsubscribe nativo somente no escopo exato /onesignal/ e limpeza do cookie/consentimento local. Mutações de SDK têm deadline de 12 s. Cada tentativa de cleanup é limitada; logout da conta prossegue em até 3 s mesmo com provedor pendurado. Timeout/falha de cleanup exige reload antes de preparar novamente, evitando reaproveitar uma operação SDK ainda pendente. Limpeza local NÃO é recibo de revogação definitiva no provedor/backend. Web Locks serializam operações entre abas da mesma origem; sem esse recurso a preparação falha restritivamente. Antes de limpar SDK/worker/cookie, revalidar GET e ownership do marker dentro do lock. Em 401/offline, o marker local exato e inalterado ainda permite retirar o consentimento/endpoint local, sem declarar revogação server-side; um marker substituído nunca é removido. Uma aba obsoleta entra em quarentena sem remover o vínculo renovado por outra aba. Sessões em segundo plano e outros dispositivos exigirão revogação persistida no dispatcher; a guarda cliente não é autoridade de entrega.

Revogar consentimento não apaga os dados já existentes no OneSignal, não revoga a permissão do sistema e não modifica inscrições de outros dispositivos. Exclusão de dados no provedor dependerá do fluxo de privacidade autorizado.

## Segurança e limitação importante do Web SDK

Documentação oficial consultada nesta rodada:
- [Web SDK v16](https://documentation.onesignal.com/docs/en/web-sdk-reference).
- [Service Worker](https://documentation.onesignal.com/docs/en/onesignal-service-worker).
- [Identity Verification](https://documentation.onesignal.com/docs/en/identity-verification).

A documentação atual informa que JWT Identity Verification não é suportada pelo Web SDK. Não ativar o toggle de verificação JWT desses aplicativos nem implementar uma sobrecarga fictícia `login(externalId, jwt)`.

O servidor usa usuário validado por Auth, exigência MFA fresca e uma única membership inequívoca retornada pelo cliente Supabase sujeito a RLS, filtrada pelo usuário autenticado. Contrato de organização ativa nesta fase: zero memberships → organization_required; exatamente uma → contexto inequívoco; duas ou mais → active_organization_required. Não ordenar/escolher a primeira organização. Seleção multi-organização futura deverá ser explícita, vinculada à sessão e validada contra memberships atuais; até lá falhar restritivamente sem inscrição. Esse contrato não altera o seletor/visual comercial existente do dashboard. Não usa user_metadata como autoridade e não aceita organização, usuário, origem ou App ID no corpo. Um alias HMAC opaco inclui origem, aplicativo, organização, usuário e nonce de navegador em cookie host-only Secure/HttpOnly/SameSite=Strict. Chaves REST e segredo HMAC permanecem somente no backend.

Esse alias reduz adivinhação; **não é Identity Verification nem prova criptográfica de posse da assinatura**. A leitura REST de usuário/assinatura comprova consistência naquele momento, não autorização forte para futuros envios. O retorno explicita `persisted: false`. Esta fase não persiste uma associação em banco nem usa o recibo para disparar nada.

Nenhum e-mail, nome, dados de câmera, perguntas, imagens ou evidências são enviados ao OneSignal pelo nosso código. O provedor recebe necessariamente dados técnicos de navegador/Push durante inscrição consentida. Nenhum segredo, endpoint de Push ou alias é exibido em logs ou diagnósticos públicos.

## Configuração externa pendente — não executada

1. Nos dois aplicativos existentes, validar Custom Code Setup, origem exata e configuração Web Push/VAPID. Desligar mensagens de boas-vindas, campanhas e automações não autorizadas; não fazer disparo de teste nesta rodada.
2. Worker público `/onesignal/OneSignalSDKWorker.js`, MIME JavaScript, sem redirecionamento de Auth/MFA; path e escopo `/onesignal/`. Não ampliar Service-Worker-Allowed para /.
3. Guardar no backend `ONESIGNAL_STANDARD_REST_API_KEY`, `ONESIGNAL_VIP_REST_API_KEY` e `MONITORIA_PUSH_IDENTITY_SECRET` (segredo aleatório forte, no mínimo 32 caracteres). Não usar NEXT_PUBLIC, não copiar valores para PR/chat/logs.
4. `MONITORIA_WEB_PUSH_ENROLLMENT_ENABLED` fica ausente/false por padrão. Somente autorização posterior pode configurar inscrição nos domínios oficiais. Isso não habilita envios.
5. Avaliar CSP efetivamente publicada e permitir somente os hosts oficiais necessários ao SDK/worker/conexões; não adicionar curingas ou relaxar autenticação, MFA ou RLS. O repositório não declara CSP hoje.
6. Não foi criada/aplicada migration nesta fase. Nenhuma configuração externa ou de produção foi modificada.

## Contrato da futura fila / evidências

`/avisos/e/[id]` reserva um ID de recibo da futura fila, nunca um ID direto de evento/Storage. Requer login, organização e MFA; atualmente retorna 404 para todos os IDs autenticados. Não consulta acontecimentos, não gera URL assinada e não publica evidências.

Antes de habilitar envios, a fila deverá resolver recibo por organização/usuário autorizados, verificar retenção e revalidar autorização de evidência pelo cliente sujeito a RLS. Não transportar imagens, vídeos, URLs assinadas ou descrições sensíveis na notificação. O link não pode ser uma autorização bearer para evidência pública.

Contrato exclusivo de canal: `push | sms | whatsapp`. Push gratuito não leva reserva de crédito; canais pagos exigem referência a reserva. O schema apenas valida formato, **não confirma saldo nem reserva recursos**. A fila futura deverá reservar/debitar/refundar créditos atomicamente e com idempotência, sem duplicar canais. Não foram inventados preços nem saldo.

Bloqueadores reais para disparos futuros: associação durável/auditável usuário-organização-dispositivo; estratégia verificável de posse e autorização diante da limitação Web; revogação server-side em logout/troca de conta/organização/sessão; fila/outbox, deduplicação, preferências, elegibilidade, retenção, limites e reserva de créditos; revisão/QA e autorização operacional separada.

## QA reproduzível

Automatizado: `npm run check`, `npm test`, `npm run build` (Node 22). Testes novos cobrem origens, configuração OFF, consentimento, SDK único, permissão por gesto, confirmação, troca de identidade, cancelamento concorrente, backend/Auth/MFA, isolamento entre organizações, corpo forjado, erros do provedor, rate limit, cookie, canal exclusivo, deeplink fail-closed e proteção do worker PWA.

Checklist manual para Preview:
- [ ] Login Standard/VIP existente; Avisos imediatamente antes de Integrações em desktop/mobile.
- [ ] Standard conserva identidade visual; VIP conserva dourado.
- [ ] Preview informa que não cria inscrição real; nenhum SDK, prompt, bell ou mensagem de boas-vindas automático.
- [ ] Nenhum saldo fictício ou aviso fictício; SMS/WhatsApp indisponíveis.
- [ ] Worker público retorna 200/MIME correto sem depender de sessão ou MFA; escopo restrito.
- [ ] Dashboard, MCP, onboarding, pagamentos, suporte e logout existentes preservados.
- [ ] Sem mudanças na landing, Agent 1.0.3, manifest/assetlinks ou fontes TWA/nativas.

QA posterior, somente após autorização/configuração nos domínios corretos e sem disparos:
- [ ] Chrome desktop e Android/TWA: permissão aceita/negada, ID assíncrono, revogação e reativação explícita.
- [ ] Safari/iOS instalado na tela inicial e navegador sem suporte: mensagens claras.
- [ ] Conta A → logout → conta B; organização e domínio diferentes; nenhuma identidade antiga confirmada.
- [ ] Negar/revogar permissão pelo sistema; aba recarregada, troca de foco, sessão expirada/MFA pendente.
- [ ] Worker PWA raiz continua registrado e intocado; não compilar APK/Agent para esta entrega.

Limites: testes de SDK/provedor são sintéticos sem rede externa; não substituem inscrição real em navegador nos domínios canônicos. Não realizar disparo para provar recebimento nesta fase.

## Compatibilidade da suite existente

A suite inicial identificou uma asserção antiga exigindo links de retenção/subprocessadores na landing, que o proprietário removeu intencionalmente antes desta tarefa. O teste foi alinhado ao contrato atual: mantém a validação do conteúdo e existência das páginas públicas e impede recolocar os links removidos. Nenhuma página comercial, texto ou fonte do Agent foi alterada. Os formulários de logout permanecem com markup/action originais; a guarda compartilhada intercepta somente POSTs para a rota canônica de signout, inclusive no onboarding, antes da submissão nativa.

A verificação de contexto também ignora respostas antigas quando há um evento mais recente, mesmo se o alias de sessão se repetir após novo consentimento.


## Associação durável futura — desenho, não aplicada

Antes de qualquer envio, implementar e revisar o contrato em [AVISOS-PUSH-BINDING-DESIGN.md](./AVISOS-PUSH-BINDING-DESIGN.md). Não há tabela/registro autoritativo de inscrição nesta fase. O template Meta monitoria_aviso_operacional_v1 está ativo como Utility segundo o proprietário; não é utilizado pelo código e não autoriza envios.

## Correção PR #32 — validação e limites

Testes acrescentados: sequência pública v16 (sem consentGiven antes de init), prepare repetido, listeners, quatro permissões, reload/cookie, identidade anterior, mudança de organização, múltiplas memberships, MFA/expiração, falhas SDK/rede/provedor e recuperação sem cancelar assinatura válida, eventos concorrentes e logout não bloqueante. Não foram realizadas inscrições reais nem disparos.

Este runtime não disponibilizou shell/navegador: testes/check/build são executados pelo workflow web da própria PR; Preview é verificada por HTTP autenticado da integração Vercel, sem contornar Auth/MFA da aplicação. A inscrição nativa real Standard/VIP, o teste entre abas e PWA/TWA interativo permanecem QA manual obrigatório após autorização separada, nos domínios corretos. Não confundir mocks ou HTTP 200 com validação de permissão/inscrição real.

QA adicional antes de publicar:
- Repetir preparação, retornar ao dashboard e recarregar: uma única inicialização e nenhum optOut de assinatura saudável.
- Reload com consentimento válido/cookie existente: pendente até confirmação; sem cookie/consentimento/contexto inequívoco: nenhum sucesso nem prompt automático.
- Alterar permissão no sistema e recuperar foco: default/granted/denied/unsupported corretos, independente do status OneSignal.
- A → logout → B; sessão expirada; organização removida/múltiplas; duas abas; conexão perdida e recuperada: sem identidade antiga confirmada, sem logout bloqueado.
- Falha de limpeza não significa revogação server-side; respeitar pedido de reload antes de nova preparação.
- Confirmar flags OFF/ausentes e ausência de requests de inscrição/envio durante Preview.

Revisão independente pré-push encontrou e corrigiu dois bloqueadores: deadline precisava abranger a restauração inteira; aba com alias antigo não podia cancelar assinatura/cookie renovados pela outra aba. Testes cobrem estágio valid pendurado, abort com SDK tardio, serialização Web Locks e dois controladores com native/cookie compartilhados. Pendência conhecida antes de habilitar inscrições: Web Locks não cancelam chamadas remotas já iniciadas no SDK: o deadline encerra a espera da interface, mas o lock permanece retido até todas as mutações rastreadas realmente terminarem. Outra aba não pode preparar inscrição enquanto a operação anterior ainda pode terminar; falta de lock falha restritivamente. Após timeout, a instância fica em quarentena e exige reload, sem declarar revogação definitiva. Cadastro durável/dispatcher continuam bloqueadores de envios.
