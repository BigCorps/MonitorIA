# Origem canônica e recuperação nativa — 17/10/2026

O painel privado resolve a organização selecionada por sessão e o vínculo com Projeto VIP no PostgreSQL. O texto do cabeçalho, o plano técnico intensive e o hostname não concedem recursos VIP. Sessões sem seleção entre múltiplas organizações usam o seletor existente de Avisos. OAuth, passkeys e MFA continuam na origem de autenticação monitoria.cam; cookies Supabase compartilhados permanecem Secure/SameSite=Lax. Redirecionamentos privados são temporários, sem cache, preservam os cookies renovados e caminhos de evidências.

## Push

A origem determina um único App ID. O backend impede inscrição no aplicativo da origem errada. Permissão, optedIn e ID isoladamente não comprovam inscrição: o controlador exige também token, assinatura PushManager do escopo exato /onesignal/, identidade e confirmação persistida pelo backend/OneSignal.

O código oficial OneSignal v16 distingue optIn (intenção) de registerForPush (inscrição). registerForPush captura erros nativos e pode deixar um registro sem token. A recuperação explícita verifica configuração pública do App ID e origem, obtém a chave pública VAPID e cria somente uma assinatura ausente no worker OneSignal ativado. Depois o SDK registra essa assinatura pelo caminho oficial e toda a cadeia de confirmação é exigida novamente. Uma assinatura saudável nunca é cancelada; worker raiz, cookies e inscrições de outros aparelhos não são removidos. Erros nativos são classificados sem registrar endpoints, tokens ou mensagens cruas.

A ausência de token nos logs anteriores apareceu nas duas origens. A canonicalização corrige a inscrição no aplicativo errado, mas não prova sozinha a resolução do serviço Push no Chrome Dev. Falhas nativas persistentes exigem diagnóstico do aparelho. Nenhum aceite de provedor é exibido como entrega confirmada.

## Piloto e regra existente

A organização Loja de Serviços mantém 90 créditos manuais de cortesia, válidos até 15/11/2026 às 21:28 de Brasília, compartilhados com Pesquisa IA. Uma única organização está autorizada, teto de três mensagens diárias. Nenhum pagamento foi simulado.

Regra auditada: feedd55b-8197-4f69-9b59-a8a589bf9a2f, Aviso teste, object_removed/intelligent, todas as câmeras, Push, 3/dia, intervalo 30 minutos, rascunho, sem destinatário autorizado na auditoria. Todas as câmeras é um escopo permitido; a única câmera Entrada da Loja estava disabled. Não habilitar equipamento nem fabricar ocorrência para afirmar entrega real.

A ativação e alterações materiais registram activated_at no banco; cliente não pode retroagir esse relógio. Varredura, enqueue e revalidação recusam ocorrências anteriores à ativação. Autorizações individuais e registros de alterações continuam preservados.

## Android

O TWA da versão publicada confiava somente em monitoria.cam. O código Android passa a declarar vip.monitoria.cam como origem adicional. Esta declaração precisa de novo APK/AAB assinado, associação Digital Asset Links válida e publicação na Play Store; um deployment web não atualiza aplicativos já instalados. O pacote e a versão do MonitorIA Agent 1.0.3 não foram alterados. Não afirmar fullscreen/delegação VIP comprovados sem esse ciclo Android.

## Verificação final

No domínio VIP canônico, autorizar este aparelho e recuperar sua inscrição quando necessário. Autorizar individualmente o destinatário da regra, ativar e usar uma câmera real habilitada para gerar uma ocorrência posterior. Conferir despacho, recebimento no aparelho, evidência autenticada, saldo e revogação. SMS/WhatsApp usam consentimento telefônico existente, mas exigem nova autorização da regra e orçamento explícito. Push automático só deve ser aprovado depois da inscrição nativa válida do piloto.
