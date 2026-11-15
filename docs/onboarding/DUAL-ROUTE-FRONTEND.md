# Onboarding com duas rotas — somente front-end (OFF)

Contrato: `src/onboarding/dual-route/contract.ts` (`onboarding-dual-route.v1`).
Branch: `feature/onboarding-dual-route`. Sem migration, sem backend, sem Agent, sem pagamento.

## Feature flags (servidor)

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `MONITORIA_ONBOARDING_DUAL_ROUTE` | desligada | `true` mostra a escolha entre as duas rotas no passo "Começar" do primeiro acesso. Desligada, a tela atual fica idêntica. |
| `MONITORIA_ONBOARDING_DUAL_ROUTE_PREVIEW` | desligada | `true` abre `/preview/onboarding-duas-rotas` (sem login, sem dados reais). Nunca abre com `VERCEL_ENV=production`. |

## Rotas

1. **Tenho um computador no local** (`local_computer`): renderiza exatamente o bloco atual
   (gravação, instalador, código de conexão e, depois, descoberta). Nenhuma linha desse conteúdo mudou.
2. **Não tenho computador / Uso sistema de monitoramento** (`cloud_assisted`): assistente em 3 passos
   (como vê as câmeras → equipamento → diagnóstico). Tipos: DVR/NVR, VMS, aplicativo, nuvem,
   ligação direta e "Não sei". Recolhe marca, modelo, quantidade, aplicativo/empresa e observações.

## Regras garantidas por teste (`test/onboarding-dual-route.test.ts`)

- Nenhum campo de senha; observações com senha, usuário, IP, porta, link de vídeo ou código de verificação são recusadas.
- `CloudAssistedGateway.acceptsCredentials` é `false` até existir fluxo seguro homologado.
- Diagnóstico local: `startsTrialClock: false`; câmeras de aplicativo/nuvem/VMS nunca são "compatíveis" sem confirmação humana (sem promessa de acesso fechado do fabricante).
- Estados: `diagnosis → requested → connecting → first_image → ready`, desvio `incompatible`.
  Sem resposta do serviço, só o diagnóstico é marcado concluído. Só `ready` libera "Escolher teste ou plano" (24 h / 60 min, fluxo existente inalterado).
- Sem PowerShell/terminal, sem termos técnicos, a MonitorIA no feminino.

## Gateway atual e próximo passo

`createConversationHandoffGateway` não grava nada: monta uma mensagem de WhatsApp com as respostas
não sensíveis. O backend futuro implementa `CloudAssistedGateway` (`submit` → `registered`, `getStatus`)
sem mudar os tipos; trocar a criação do gateway em `cloud-assistant.tsx` é a única alteração de UI necessária.
