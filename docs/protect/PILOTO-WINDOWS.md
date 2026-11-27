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

A identificação requer um único desaparecimento, retorno e estabilidade após reinício. Endereços locais ou privados são rejeitados de forma conservadora. A verificação de ausência é registrada a partir de 15 segundos. A ausência é confirmada quando uma verificação saudável completa 60 segundos sem evidência do terminal. A busca complementar de DHCP roda em segundo plano e continua após a confirmação. O retorno exige duas confirmações. A falha de rede invalida o estado imediatamente e, após três verificações malsucedidas, registra interrupção geral. Os eventos com falha de envio são mantidos localmente com seu horário e identificador originais. Eventos superados ou com mais de 90 segundos ficam apenas no histórico. A recuperação de processo usa reinício da tarefa na sessão conectada ao Windows. Após reiniciar, o monitoramento retoma quando o usuário entra na mesma conta. A janela pode ficar fechada e a tela pode ficar bloqueada.

A versão 0.4 mantém um inventário com vários terminais da mesma rede e lê as alterações sem reiniciar a tarefa. Mudança de endereço do computador ou do roteador exige nova identificação. Redes com isolamento, proxy ARP, VLANs diferentes, IPv6 exclusivo e terminais silenciosos em repouso podem ser incompatíveis. Cada resolução ARP nova substitui uma entrada local de vizinhança. A homologação deve medir o impacto em um computador dedicado antes de testar no host de câmeras. Falha apenas da internet não interrompe a leitura local, porém pode impedir push. Indisponibilidade do computador ou do processo é observável pela data do último estado local. Heartbeat remoto e aviso central de indisponibilidade pertencem à implementação seguinte.

## Push privado do piloto

As rotas de pareamento e push ficam fechadas na produção. O piloto aceita um código novo de conexão emitido para a Casa Verde, pela mesma conta do destinatário autorizado. O pareamento consome o código diretamente, sem chamar a rotina de substituição do computador de câmeras. A credencial assinada é guardada no Windows por DPAPI.

O preview usa `MONITORIA_PROTECT_PILOT_SITE_ID`, `MONITORIA_PROTECT_PILOT_BINDING_ID`, `MONITORIA_PROTECT_PILOT_PUSH_ORIGIN` e `MONITORIA_PROTECT_PILOT_EXPIRES_AT` restritos à branch. O servidor usa as credenciais existentes do Supabase, do hash de pareamento, da identidade de push e do aplicativo OneSignal. A entrega está restrita a uma inscrição ativa previamente selecionada. O piloto reaproveita o consentimento de push e o vínculo com a organização. Regras e preferências por tipo de evento ainda requerem integração com o dispatcher.

O Windows compartilha o estado de saúde do roteador e mantém estados de presença independentes por terminal. A descoberta assistida, a verificação recorrente e a busca complementar usam limites de quatro, dois e dois trabalhos paralelos respectivamente. A primeira alteração no inventário preserva o cadastro legado e grava a lista com substituição atômica.

## Validação executada

- TypeScript em Node 22 e 37 testes direcionados de Protect, Avisos, pagamentos InfinitePay e contrato de release do Agent.
- Testes de identificação e presença em PowerShell 7 no Linux, análise sintática de todos os scripts e compilação do adaptador C#.
- Revisão independente da autorização da rede, da identificação ambígua e da rota de push.

Pendente em campo: execução nativa do adaptador, tarefa agendada, repouso e recuperação com as maquininhas reais, envio OneSignal e acompanhamento de 24 horas.

## Próximos marcos

1. Executar a homologação de 24 horas na Loja de Serviços, com push real, instalação/reinício no Windows e terminais físicos. Calibrar tempos de ausência e medir repouso, mudanças de IP, impacto da atualização ARP e falhas.
2. Integrar ao serviço oficial por módulos independentes e pelos gates de assinatura atuais. Implementar heartbeat remoto, alerta central de indisponibilidade e integração do estado por estabelecimento ao painel web.
3. Implementar onboarding, dashboard, pausa, manutenção, assinatura independente, avisos e painel administrativo. Ativar o teste após identificação e confirmação de que o monitoramento está operacional.
4. Implementar landing sem preço, checkout, cancelamento, franquias, relatórios e conversão para câmeras. Liberar comercialmente após homologação e aprovação. Evoluir integrações com evidências, Linux, Android e roteadores após os marcos anteriores.

O [roteiro de campo](../../protect/pilot/README.md) acompanha o pacote experimental.
