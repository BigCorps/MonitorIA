# MonitorIA — revisão comercial das landings (branch de Preview)

## Escopo e decisões

- Mantidas identidades Standard (azul-marinho/menta) e VIP (preto/dourado), modelos comerciais e jornada VIP assistida.
- Standard: slogan de `appConfig`, proposta direta, CTA de teste, CTA de demonstração, as modalidades 24h/1 câmera e 60min/até 6 câmeras e requisitos de compatibilidade mais claros.
- VIP: proposta de pesquisar uma operação com dezenas de câmeras, CTA de demonstração assistida e link direto para pacotes existentes, sem checkout aberto.
- Demonstração conceitual compartilhada com temas separados: não inclui resultados ou imagens fictícias de clientes. Captura real autorizada ainda deve substituí-la quando disponível.
- Ajustada mensagem do pagamento para respeitar a flag `MONITORIA_CARD_PAYMENTS_ENABLED`, sem prometer recorrência automática.
- O FAQ responde à procura por integrações PDV **sem anunciar homologação ou contratação pública**.
- Avisos por WhatsApp/Push **não anunciados como disponibilidade universal**: gates por organização e por provedor podem restringir entrega a pilotos.
- Saúde das câmeras e continuidade comunicadas com limites: análises dependem de evidência e correspondências são prováveis.
- Removida régua comparativa de retenção de DVR/nuvem não comprovada; restantes preços e planos não foram modificados.
- FAQ visível e JSON-LD agora usam a mesma resposta de pagamento condicionada ao checkout.

## Materiais a levantar antes da publicação

1. Captura de tela ou gravação aprovada da **Pesquisa IA** com uma pergunta real, horário, resumo e evidência; remover dados pessoais, placas, nomes de clientes, IPs e imagens sem consentimento.
2. Confirmação em ambiente de produção do **checkout de cartão**, incluindo prova de pagamento e ativação. Sem a flag, a página só declara Pix.
3. Homologação formal de integração **PDV Legal** antes de publicidade como recurso liberado, com contrato comercial e público-alvo definidos.
4. Checklist de disponibilidade universal dos **avisos**, incluindo provedores, habilitação por organização, consentimento, cotas e entrega comprovada.
5. Checagem visual Standard/VIP em 360, 390, 768, 1024 e 1440 px, CTAs, cabeçalhos, leitura e navegação.
6. Rodar `npm run check` e os testes dirigidos `node --import tsx --test test/landing-sales-conversion.test.ts test/vip-landing-premium.test.ts test/landing-availability-copy.test.ts test/vip-gate6.test.ts` no checkout completo do repo. Não houve execução de Node/Next no ambiente do conector GitHub.

## Limites de implantação

Não houve merge em `main`, deploy, alteração de `staging`, cobrança, migrations, Vercel, Agent ou autenticação. Somente branch de conteúdo/CSS/testes/SEO. A revisão visual precisa passar no Preview antes de `staging`/produção.
