# Homologação integrada do MonitorIA Protect 1.0

A branch `feature/monitoria-protect` contém a publicação candidata. As rotas comerciais permanecem restritas ao Preview. A validação em produção e o merge são marcos aprovados separadamente.

## Evidências do candidato

| Etapa | Evidência |
| --- | --- |
| Windows PowerShell 5.1 | O Downloads validou instalação, inicialização, tarefa oculta, pareamento DPAPI, fixtures de inventário e eventos e atualização com a janela anterior aberta. [Execução](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/46102279685) |
| Candidato qualificado | Arquivo 1.0.0 compilado do commit `ddfbe813e9f876c7e3ede49e1ac29993a35dd803`, preservado criptografado com o manifesto interno. O SHA-256 do executável sem assinatura é `263d80c052ded7809fad1b8fe0044706d1e12728cb9594f92e81337aae9af705`. [Artefato no Downloads](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/46102279685/artifacts/15245519083) |
| Assinatura | A pré-verificação privada terminou antes de executar as etapas de credenciais. [Execução privada](https://github.com/BigCorps/MonitorIA/actions/runs/46102319806) |
| Preview web | A Vercel bloqueou a implantação na etapa de colaboração da equipe, antes do build. [Implantação bloqueada](https://vercel.com/ithiels-projects/monitoria/4gxEnHWKrT6RsBoP1Ujh7aMcVbGA) |

O artefato qualificado é interno e ainda não possui assinatura. O workflow de assinatura no repositório privado valida o resultado da execução, o digest do arquivo criptografado, o commit, o destino embarcado e o SHA-256 do executável. A assinatura SSL.com exige os vínculos privados existentes. O workflow faz uma segunda instalação do pacote assinado e verifica Authenticode e carimbo de tempo antes de guardar uma cópia criptografada e um rascunho privado.

## Gate de homologação real

A homologação com provedores usa apenas uma organização autorizada, com a versão candidata das migrations e da Edge Function Pix. O Preview precisa responder no HTTPS antes de qualquer teste financeiro ou envio de produção. O plano de teste exige:

- Cliente novo, Standard e VIP. Validar a entrada comercial, a configuração do estabelecimento, o download oficial e a experiência Protect-only.
- Primeiro vínculo e atualização do Windows com equipamentos reais. Preservar a instalação de câmeras e verificar a migração de uma instalação piloto autorizada antes de distribuir uma atualização para quem já usa o piloto.
- Push, SMS e WhatsApp nos destinos verificados de teste. Para WhatsApp, confirmar a aprovação do template específico do Protect e testar a entrega com o remetente autorizado.
- Pix real de mensalidade, anuidade e pedido agrupado. Confirmar ativação por local, renovação antecipada, vencimento isolado e pacote avulso. Validar a execução automática da conciliação no Preview.
- Ausência individual, falha de rede, perda de comunicação, recuperação e relatório diário. Confirmar a entrega dos avisos e a permanência no histórico.
- Verificar o instalador assinado, conferir a cópia recuperável e obter autorização para merge e publicação.

A homologação integrada usa a matriz de teste de [Pix](PIX-PREVIEW.md) e [Avisos](AVISOS-PREVIEW.md). A Vercel nativa agenda os crons no ambiente de produção. Nos testes, cada chamada deve atingir explicitamente o Preview autorizado.
