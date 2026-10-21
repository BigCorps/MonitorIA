# MonitorIA — handoff para Preview das landings Standard e VIP

## Decisões e entrega

- Revisão exclusiva de landings, copy, SEO e testes. Identidades Standard e VIP preservadas.
- Hero Standard com slogan canônico, proposta direta, CTAs Testar grátis e Ver como funciona.
- Hero VIP com proposta de escala, Solicitar demonstração e Conhecer os planos. Venda assistida, convites, proposta e noindex mantidos.
- Standard: seção com oito diferenciais imediatamente após o hero (duas colunas no desktop, uma no mobile). Primeiro card apresenta ChatGPT, Claude e outros assistentes compatíveis, condicionado à integração habilitada e autorizada. VIP não muda.
- Demonstração conceitual depois dos diferenciais no Standard e logo após o hero no VIP, sem resultados ou imagens inventados. Substituir por demonstração real autorizada, se aprovada.
- Standard: duas modalidades de trial (24h/1 câmera e 60min/até 6), sem cartão; 7 dias de exploração.
- **Conforme confirmação expressa do responsável (20/10/2026)**, comunicar pagamento via Pix ou cartão de crédito no checkout BigCorps com InfinitePay (handle $bigcorps). **Sem recorrência automática no cartão**. O checkout financeiro e suas flags não foram alterados.
- **Avisos inteligentes disponíveis**: WhatsApp e Push, condicionados a regras, habilitação, consentimento e limites. Sem prometer ativação automática/universal.
- **Integração com PDVs disponível sob implantação assistida**: inclui PDV Legal e sistemas compatíveis. Depende de homologação por operação. **Não liberar main antes do aval da Dreams Foods**, conforme decisão do responsável.
- Sem depoimentos, estatísticas ou vídeos de clientes não autorizados. Limites da IA e compatibilidade conservados.
- As mesmas respostas do FAQ aparecem no JSON-LD SEO, evitando divergência dos meios de pagamento.

## Material real a providenciar (não bloqueia revisão da branch)

O responsável poderá fornecer gravações de Dreams Foods, Meeting Soluções e Loja de Serviços. Selecionar uma evidência real com horário/resumo/imagem da Pesquisa IA, anonimizar dados de pessoas, empresa, horários sensíveis, endereços e identificadores, e obter autorização explícita para publicação de cada trecho. O oferecimento de material não equivale a licença de divulgação.

## Validação ainda necessária

- `npm run check` e testes dirigidos `node --import tsx --test test/landing-sales-conversion.test.ts test/vip-landing-premium.test.ts test/landing-availability-copy.test.ts test/vip-gate6.test.ts` no checkout completo do repositório.
- Inspeção visual/funcional nas resoluções 360, 390, 768, 1024 e 1440px, links de CTAs, contrastes e navegação.
- Validar diferenças Standard/VIP e impedir regressões nos fluxos de convite e testes.
- Somente depois da revisão visual autorizada usar `staging`/Preview; não houve alteração em main nem deploy.
