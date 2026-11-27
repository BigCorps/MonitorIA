# MonitorIA Protect · diagnóstico e prova de conceito Windows

Base auditada em `main` no commit `43f3b1d0e4393ca0f8dca1271339df8caf1ca835`.

| Componente atual | Reaproveitamento |
| --- | --- |
| Agent Core 1.0.3 e distribuição 1.0.5 | O Windows 24/7 já tem assinatura Authenticode, manifesto Ed25519 e gates manuais. O piloto usa tarefa Windows isolada. O módulo futuro deve compartilhar o serviço, o pareamento e a atualização, com vídeo carregado apenas quando contratado. |
| Supabase | `organizations`, `organization_members`, `sites` e `agents` já fornecem escopo. O Agent atual pode comprovar a identidade da instalação e já tem heartbeat. A rota experimental reutiliza vínculos e rate limit existentes. O produto precisa de autorização e dados próprios por estabelecimento, com RLS. |
| Cobrança | Pix, webhooks, confirmação e renovação existem. O cartão InfinitePay é checkout hospedado sob flag e confirmado pelo backend. O modelo atual é centrado em câmeras. Protect precisa de assinatura distinta por estabelecimento, teste próprio de 24 horas iniciado após operação e preço de R$ 49,99 exibido no onboarding. Renovação automática por cartão depende de implementação e validação. |
| Avisos | O pipeline possui inscrições OneSignal, revalidação, deduplicação e contratos de gateway para WhatsApp e SMS. O piloto usa uma única inscrição verificada. Produção deve usar o dispatcher durável com elegibilidade vigente, franquias, templates aprovados e histórico. |
| Acontecimentos e relatórios | A timeline e o pipeline em `src/daily-reports` são pontos de extensão. Eventos Protect devem ter identidade própria por local e vínculos opcionais à captura de evidência quando houver câmeras contratadas. |

## Implementação da prova de conceito

O piloto usa IPv4 diretamente conectado e intervalos de /24 a /30. O Windows solicita resposta ARP nova com `ResolveIpNetEntry2`, com até oito verificações paralelas. A tabela de vizinhança indica onde procurar o terminal após mudança de IP. A entrada em cache, por si só, não confirma presença. No monitoramento, a identidade do roteador autorizado é verificada antes de consultar outros endereços. Os MACs ficam no computador. A lista editável `vendors.csv` contém sugestões a partir de atribuições de fabricantes do catálogo `nmap-mac-prefixes`.

A identificação requer um único desaparecimento, retorno e estabilidade após reinício. Endereços locais ou privados são rejeitados de forma conservadora. A ausência exige pelo menos 60 segundos de leituras negativas e uma busca completa pelo mesmo identificador na rede, o que pode levar alguns minutos em /24. O retorno exige duas confirmações. A falha de rede invalida o estado imediatamente e, após três verificações malsucedidas, registra interrupção geral. Os eventos com falha de envio são mantidos localmente com seu horário e identificador originais. Eventos superados ou com mais de 90 segundos ficam apenas no histórico. A recuperação de processo usa reinício da tarefa na sessão conectada ao Windows. Após reiniciar, o monitoramento retoma quando o usuário entra na mesma conta. A janela pode ficar fechada e a tela pode ficar bloqueada.

O piloto protege um único cadastro. Mudança de endereço do computador ou do roteador exige nova identificação. Redes com isolamento, proxy ARP, VLANs diferentes, IPv6 exclusivo e terminais silenciosos em repouso podem ser incompatíveis. Cada resolução ARP nova substitui uma entrada local de vizinhança. A homologação deve medir o impacto em um computador dedicado antes de testar no host de câmeras. Falha apenas da internet não interrompe a leitura local, porém pode impedir push. Indisponibilidade do computador ou do processo é observável pela data do último estado local. Heartbeat remoto e aviso central de indisponibilidade pertencem à implementação seguinte.

## Push privado do piloto

A rota `POST /api/protect/pilot/push` fica fechada na Vercel de produção. Para habilitar em validação, use credencial aleatória exclusiva de 32 bytes em hexadecimal, guardada no Windows via DPAPI, e configure no servidor:

- `MONITORIA_PROTECT_PILOT_TOKEN_SHA256`, hash hexadecimal SHA-256 da credencial textual.
- `MONITORIA_PROTECT_PILOT_EXPIRES_AT`, vencimento UTC de até sete dias.
- `MONITORIA_PROTECT_PILOT_SITE_ID`, estabelecimento autorizado.
- `MONITORIA_PROTECT_PILOT_BINDING_ID`, inscrição vinculada a membro da organização do estabelecimento.
- `MONITORIA_PROTECT_PILOT_PUSH_ORIGIN`, origem da inscrição no aplicativo OneSignal existente.
- `MONITORIA_PUSH_IDENTITY_SECRET` e a chave OneSignal do aplicativo correspondente, somente no servidor.

Renove ou remova a configuração para revogar o piloto. O cliente envia somente ID do evento, tipo e horário. O servidor verifica a inscrição e o vínculo ativo no OneSignal, deduplica no provedor e permite até 12 tentativas por hora para o estabelecimento. O endpoint ainda não usa toda a política de revalidação de sessão, MFA e geração do dispatcher de produção. O aceite da API do provedor é distinto do recebimento no celular.

## Validação executada

- TypeScript em Node 22 e 37 testes direcionados de Protect, Avisos, pagamentos InfinitePay e contrato de release do Agent.
- Testes de identificação e presença em PowerShell 7 no Linux, análise sintática de todos os scripts e compilação do adaptador C#.
- Revisão independente da autorização da rede, da identificação ambígua e da rota de push.

Pendente em campo: execução nativa do adaptador, tarefa agendada, repouso e recuperação com as maquininhas reais, envio OneSignal e acompanhamento de 24 horas.

## Próximos marcos

1. Executar a homologação de 24 horas na Loja de Serviços, com push real, instalação/reinício no Windows e terminais físicos. Calibrar tempos de ausência e medir repouso, mudanças de IP, impacto da atualização ARP e falhas.
2. Integrar ao serviço oficial por módulos independentes e pelos gates de assinatura atuais. Implementar inventário múltiplo, pareamento, heartbeat remoto, fila durável e estado por estabelecimento.
3. Implementar onboarding, dashboard, pausa, manutenção, assinatura independente, avisos e painel administrativo. Ativar o teste após identificação e confirmação de que o monitoramento está operacional.
4. Implementar landing sem preço, checkout, cancelamento, franquias, relatórios e conversão para câmeras. Liberar comercialmente após homologação e aprovação. Evoluir integrações com evidências, Linux, Android e roteadores após os marcos anteriores.

O [roteiro de campo](../../protect/pilot/README.md) acompanha o pacote experimental.
