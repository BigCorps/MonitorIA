# MonitorIA — versão feminina do template WhatsApp (a homologar)

**Regra da marca:** usar **a MonitorIA** em todas as comunicações (AGENTS.md).

O template de produção `monitoria_aviso_operacional_v1` **já foi aprovado pela Meta**.
Seu texto fixo ainda contém "O MonitorIA". Alterá-lo unilateralmente no código
não altera o conteúdo salvo na Meta e pode interromper o envio das mensagens.

## Proposta v2 (não habilitada)

- **Nome:** `monitoria_aviso_operacional_v2`
- **Categoria:** Utility, conforme avaliação e aprovação da Meta
- **Idioma:** pt_BR
- **Corpo proposto:**

> A MonitorIA identificou um acontecimento correspondente ao aviso que você configurou.
>
> *Aviso:* {{1}}
> *Câmera:* {{2}}
> *Data e horário:* {{3}}
>
> Toque no botão abaixo para consultar o acontecimento e as evidências disponíveis no seu painel.

- **Botão:** manter sufixo `evidenceReceiptId` na URL segura `/avisos/e/<recibo>`.
- **Atenção:** validar endereço do botão aprovado pelo provedor e preservar
  o domínio do cliente, login, sessão, MFA e organização de cada destinatário.
- **Migração segura:** 1) enviar v2 à Meta; 2) verificar aprovação e conteúdo
  remoto exatos; 3) atualizar conjuntamente os gateways BigCorps/minhAi e MonitorIA
  em branch + testes de integração; 4) ativar sob gate, testar WhatsApp real;
  5) somente então descontinuar v1.

Não publicar nem disparar um template não aprovado.
