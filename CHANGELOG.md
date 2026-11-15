# Changelog — MonitorIA

Este changelog registra marcos do produto; detalhes intermediários permanecem no histórico do Git.

## 2026-11-15 — Preparação DataVirtua e reconciliação Supabase

- Prefixos das três migrations alinhados às versões aplicadas20261115173306/315/324, SQL/hashes íntegros, sem reparo remoto/reaplicação.
- Guia PowerShell/diagnóstico, chave e artefatos fixados, inventário/operador/verificação sanitizada. Console+segunda chave+novo login após harden antecedem firewall.
- Compatibilidade real1.0.5: topdir do tar corrigido, /stream0 do catálogo congelado e uma fonte por instalação; Agent/VM existente1.0.6 intocados. Binário oficial e IPC sem pareamento passaram em Ubuntu22 descartável.

## 2026-11-15 — Correções cloud assistido, PR #152

- Migration adicional libera apenas atualizações comerciais legítimas dos trials em câmera cloud, sem conceder service_role e sem mudar guards para instalações locais.
- Tracking persiste nas fases de contexto/comercial após cadastro/reload; prontidão desatualizada bloqueia avanço.
- MFA canônica no gateway e policy restritiva na tabela cloud; entrada em running revalida imagem/prontidão.
- Aplicação dos três SQL pendente via conector no banco principal autorizado; flags OFF, sem merge/deploy ou alteração remota.

## 2026-10-05

### VIP — piloto GPT-6 Luna
- VIP passa a usar `gpt-6-luna` em visão, perfil e fallback generativo da Pesquisa IA.
- Standard permanece `gpt-5-nano`.
- Seleção do modelo depende do vínculo com Projeto VIP, não do plano `intensive`.
- Tabela de custo e reasoning específicos do Luna adicionados.

### VIP — venda assistida
- link individual por vendedor;
- landing assistida;
- Clarity identificado apenas na superfície pública;
- acompanhamento estruturado do onboarding e piloto;
- CTA assistido substitui formulário genérico;
- evidência em vídeo Intensive destacada comercialmente.

### Canonização
- documentação de Gates concluídos deixa o `main`;
- fontes canônicas passam a ser `AGENTS.md`, `README-CONTINUIDADE.md` e `docs/PRODUCT-CONTRACT.md`.

## 2026-10-03

### Robustez
- estado operacional compartilhado Standard/VIP;
- discovery e deduplicação conservadora;
- diagnóstico/recovery assistido;
- backlog 1.0.4 separado sem alterar o Agent.

### Landing comercial
- fluxo de venda reorganizado em dor → prova → diferenciação → produto;
- prova matemática de volume de vídeo;
- Standard e VIP preservam contratos de trial e backend.

## Release 1.0.3

- Core local consolidado;
- Windows 24/7, Store, Linux x64 e arm64;
- fila/evidência duráveis;
- reparo preservando câmeras;
- contratos de Store, privacidade e operação protegidos por testes.
