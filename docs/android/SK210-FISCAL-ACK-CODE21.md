# SK210 / Dreams Foods — 0.2.19-private (code 21), correção da revisão Codex P1

## Causa do bloqueio
A revisão independente de `BigCorps/MonitorIA#193` identificou que a candidata 0.2.18 poderia entregar MP4 e JPEG ao Storage e **ainda assim** perder o ACK fiscal: o POST opcional `/api/agent/pdv/sequences` tinha `callTimeout=50 s`, mas era executado depois de um guard que reservava apenas 35 s para `/complete`. Exemplo Codex: uploads acabam em t=189 s, 74 s de JPEG, POST 40 s, ACK só em t=303 s; lease fiscal tem 300 s. Mídia salva, mas confirmação rejeitada como `claim_expired`.

## Correção definitiva desta candidata
- **Prioridade fiscal**: não alterar `/complete`, o escopo da venda, integração, caixas, zonas ou os contratos de mídia; MP4 e preview são carregados primeiro e o ACK de vídeo continua independente da IA.
- **Conservador no relógio**: tempo de claim é ancorado **antes** do GET ao backend (claim ocorreu dentro da chamada), usando `SystemClock.elapsedRealtime`.
- **Reserva de ACK**: 65 segundos (50 s do HTTP padrão de conclusão, mais 15 s margem). O envio de IA não entra nessa janela.
- **Limite do POST opcional**: OkHttp específico com `callTimeout` entre 5 e 30 segundos, calculado a partir do orçamento restante; margem adicional de 5 s para execução local. Se restarem menos de 5 s, **não enviar** IA e confirmar o MP4 como pronto com interpretação inconclusiva.
- **Extração de imagens**: mantém até 64 quadros JPEG da mídia H.264 original, com teto de 75 s e os mesmos limites de resolução/bytes; não aumenta chamadas nem payload fiscal. Não rodar se o claim estiver próximo do vencimento.
- **Não usar transporte sem limite**: `AgentTransport.submitFiscalVisual` falha fechado se não houver implementação de deadline; `Backend` implementa o timeout real.
- **Segurança**: `SecurityException` continua propagada para pausar captura não autorizada; demais falhas opcionais não impedem `/complete`. Nunca inventar uma contagem visual quando a IA não é recebida.
- **Testes**: cinco regressões JVM com relógio/controlador de transporte sintético: P1 com 189+74+40 s, caso saudável, decoder atravessando limite, POST que atinge timeout, e timeout reduzido a 5 s perto do fim. Mantém o ensaio Android 13 de MP4 fiscal completo, reboot real, fila, reinstalação, permissões, PostgreSQL e contrato PDV.

## Implantação
- **Não** mesclar main, alterar Supabase, VM, RTMP, firmware, terminais ou configurações do PDV; não publicar para outros clientes.
- Compilar e assinar pelo repositório separado `BigCorps/MonitorIA-Downloads`, com mesmo applicationId/certificado e versão `0.2.19-private`, code21.
- Mesmo com CI verde, **não homologado** até o próximo acesso físico ao SK210. Iniciar de modo manual, vídeo pesado desativado por padrão, observar o aplicativo do caixa, depois ativar vídeos em janela supervisionada; avaliar venda de ambos os terminais e eventual throttling.
- Requer comentário/revisão subsequente do Codex confirmando resolução do P1, além dos testes automatizados; outros riscos operacionais podem permanecer.
