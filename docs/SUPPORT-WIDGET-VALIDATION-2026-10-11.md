# MonitorIA — suporte Standard/VIP: revisão de integração

Base main: `c7e13aec8a9935fa772f195685ea3f58728c83e1`. Correção em
`fix/support-widget-variant`; nenhuma alteração no backend minhAi.

## Correções locais

Carregamento somente no primeiro clique, Promise única, mount único por sessão,
reabertura sem reconstruir iframe e cancelamento ao navegar para página privada.
A ajuda usa a API pública open, com atributo próprio, evitando a delegação central
que exige #appView e evitando dois handlers. Variante é determinada exclusivamente
por hostname/caminho, com product monitoria, mode floating/manual e cores Standard
#58E2C7 / VIP #D4AF37. Nenhum dado de câmera, conta ou sessão é acrescentado ao
contrato. Referrer do script transmite somente origem.

## Validação e limites

- TypeScript PASS, 642 testes automatizados PASS, build web PASS e revisão
  independente da integração aprovada. Build usa valores Supabase sintéticos;
  não comprova bindings secretos do deployment real.
- 72 verificações Chromium locais com componente React real e snapshot do loader
  público observado: larguras 390/1280, quatro caminhos, abertura, reabertura,
  carregamento único, mensagens de origem inválida, descarte e dashboard preservado.
- O iframe remoto foi bloqueado nesse teste; zero chamadas ao backend central.
  Emulação móvel não equivale a aparelho Android físico.
- Loader observado SHA256: `79e7fabe2d6e9c1c7baf37d3a75f7dbf5e145db2b4e788a09de41102d6f1015d`.
- Loader publicado observado ignora variant e não a transmite ao iframe. Cor local
  dourada foi validada; tema dourado interno NÃO foi validado.
- CSP central permite origens canônicas MonitorIA, mas não Preview Vercel. Não
  desativar proteção nem adicionar wildcard para testar.
- Runtime atual sem bindings secretos e sem rede para hosts reais. Proprietário
  informou não conseguir configurar outro runtime nesta rodada. Nenhum teste real
  de três mensagens, Auth, atendimento humano ou WhatsApp foi realizado.
- Causa do erro POST/sessões permanece sob investigação do agente minhAi. A
  integração não mascara esse erro nem implementa transporte paralelo.
- Repositório não fornece script/configuração lint; não acrescentamos dependências.

## Gates antes de merge

Agente minhAi confirma publicação do contrato mount({product, variant, mode}),
propagação da variante ao iframe e funcionamento POST/sessões. Em runtime autorizado,
validar três mensagens consecutivas sobre funcionamento/preços, fechar/reabrir,
Standard/VIP, tema interno dourado, humano/WhatsApp e Chrome Android/desktop.
Validar Preview sem enfraquecer frame-ancestors. Merge condicionado a esses gates;
main/staging, Agent 1.0.3, migrations, flags e worker permanecem intactos.
