# Submissões públicas da MonitorIA — OpenAI e Claude

Preparado em 16/12/2026 sobre `main` @ `827666a4`; atualizado com a `main` @ `ade25e42` (F1–F5 publicados). Um único servidor MCP: `https://monitoria.cam/mcp` (17 ferramentas somente leitura, OAuth 2.1 + PKCE + DCR via Supabase).

Esta pasta contém apenas materiais de submissão, scripts de validação e especificações. **Este PR não altera app/, src/, supabase/ nem agent/** (as páginas públicas vieram da PR #333). Nada foi enviado aos portais, publicado ou implantado.

## Status

| Entrega | Classificação | O que falta |
|---|---|---|
| **OpenAI** — ZIPs 1.0.3 construídos a partir do 1.0.2 aprovado (recuperação mínima com `type: http`, recomendada; transparência; reserva sem `type`) | **Artefatos validados; aguardando alteração externa** | OpenAI restaurar a associação do MCP migrado e confirmar `type: http` e o bloco `auth` (chamado #17823458). F1 e F3 publicados em 16/12/2026 |
| **Claude** — listagem e pedido de esclarecimento | **Pronta para envio do pedido de esclarecimento; aguardando resposta da Anthropic** | F1–F5 publicados em 16/12/2026. Falta, com autorização: enviar `REVIEW-RESPONSE.md` §B (Opção B, sem B1) e, depois da resposta, reenviar a listagem e executar os casos no Claude |

## Estrutura

```
submissions/
├── README.md
├── shared/
│   ├── MCP-TECHNICAL-AUDIT.md         auditoria dos 12 itens + observações
│   ├── CROSS-PLATFORM-VALIDATION.md   testes, probe ao vivo, isolamento entre plataformas
│   ├── FRONTEND-CHANGES-REQUIRED.md   F1–F6 para o agente de frontend
│   └── BACKEND-CHANGES-REQUIRED.md    B1–B5 propostas (não implementadas)
├── openai/
│   ├── original/                      ZIP 1.0.2 aprovado (somente leitura) + SHA256SUMS
│   ├── source/                        .codex-plugin/plugin.json, .mcp.json, assets/
│   ├── review/test-cases.json         5 positivos + 3 negativos
│   ├── artifacts/                     3 ZIPs (variantes), SHA256SUMS, INVENTORY.json
│   ├── PACKAGE-COMPARISON.md          original × variantes, type, formato, oauth × mixed
│   ├── VALIDATION.md · RELEASE-NOTES.md · REVIEW-CHECKLIST.md
│   └── SUPPORT-CASE-17823458.md       relatório para o chamado (inglês)
├── claude/
│   ├── LISTING.md · REVIEW-RESPONSE.md · POLICY-COMPLIANCE.md
│   └── REVIEW-CHECKLIST.md · TEST-CASES.md
└── scripts/
    ├── build_openai_package.py        build determinístico das variantes + validação
    └── probe_mcp_public.py            probe anônimo e somente leitura do servidor e páginas
```

Testes: `node --import tsx --test test/mcp-directory-submissions.test.ts`.

O ZIP OpenAI **não** é reutilizado para o Claude: o diretório da Anthropic recebe a URL do servidor remoto e a listagem preenchida no portal, sem pacote.
