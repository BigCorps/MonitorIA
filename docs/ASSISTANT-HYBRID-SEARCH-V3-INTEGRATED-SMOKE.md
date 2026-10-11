# Smoke integrado real isolado — Standard/VIP, Auth, MFA e Storage

Status e bloqueadores vigentes: [validação v2](ASSISTANT-HYBRID-SEARCH-V3-V2-FOLLOWUP.md). A execução desta rodada usa **serviços reais**, não mocks de HTTP/Auth/Storage. Somente fixtures e PNG sintéticos, sem segredos remotos nem chamadas pagas.

## Reprodução

Prerequisitos: Docker local, Node22, dependências do projeto instaladas, Python/psycopg3.2.10. As exportações de catálogo/schema/histórico e policies usadas pela reconciliação precisam estar em `work/`, ignorado por git, com os nomes esperados em `scripts/reconcile-assistant-hybrid-v3-schema.py` e `scripts/fixtures/assistant-local-smoke-v3/restore.py`. Capturas de metadados não contêm linhas de clientes; não publicar exports brutos nem segredos. Confirmar histórico153 e ausência das três pendentes. O harness não aceita DSN remoto, e exige entrada dentro de `work/`.

```sh
work/native-venv/bin/python scripts/validate-assistant-integrated-local-v3.py --input work
```

O script recusa colisões de containers/portas/network, cria rede Docker interna **sem egress**, restaura public/private observado (histórico153) sobre schemas reais instalados de Auth/Storage, gera chaves/usuários descartáveis e executa check/test/build web Node22 antes de subir duas aplicações Next. Valida primeiro a compatibilidade sem as migrations; só então aplica o bundle pendente **somente local**, confirma histórico156 e repete as consultas e o smoke completo. `OPENAI_API_KEY` e provedor pago explicitamente vazios no build/runtime, flags OFF, nenhuma chamada de embedding. Remove processos/containers/network próprios e credenciais em finally, mesmo sob falha. Relatórios públicos têm apenas nomes/checks/durações; logs, cookies, JWT e URLs assinadas ficam em `work/` e não devem ser publicados.

Versões: PostgreSQL17/pgvector digest `feb68f4f15446397d8cac7f4fe48fe4586de83160d1fc48b46283312d1a33966`; GoTrue2.196.0 digest `c0c25187a6b835e65a6f6e6c6b39d090e832d40e6de5186f2c038e0411944232`; Storage1.74.0 digest `f1546fac6d1c7e345428ac904bfaa7be7cecd50a1f549fe1cf38c628a7b15c85`; PostgREST13.0.7. Auth/Storage schema migrate via os próprios serviços locais. Gateway transparente de loopback preserva respostas reais, inclusive HEAD.

> Gate pré-migration adicional da PR #8: [comportamento antigo/instalado e relatórios](ASSISTANT-HYBRID-SEARCH-V3-PRE-MIGRATION-COMPATIBILITY.md). As 138 verificações abaixo continuam sendo repetidas depois desse gate.

## Cobertura

- **44** verificações do runner integrado: ambas superfícies, dashboard Standard/VIP e VIP path canônico, helper/RPC AAL2 positivo, AAL1/outsider/revogado/expirado negativos, consulta SSR com evidência própria, anônimo/AAL1/câmera estrangeira negados, refresh SSR real com Set-Cookie, PNG por broker privado/no-store, assets vencidos/estrangeiros/AAL1 negados.
- **28** Storage direto: download/list autorizados, organizações isoladas, MFA/retention, anônimo, assinatura arbitrária direta (inclusive TTL longo/sign_many) negada.
- **38** lexical/resumo/fallback: vocabulário desconhecido, ausência de resultados, negação, frases exatas, criança visual/baixa confiança/menção textual, assuntos compostos/idade/aspas/verbos alternativos, qualificadores de entrega preservados, pedidos ambíguos explicitamente rejeitados; resumo real e guard MFA/acesso; RPC real sem embeddings preserva lexical, zero provider calls, total inexato nunca tomado por contagem.
- **28** retenção: exclusão de evento/asset, evento vencido, assets sem evento, retenção nula compatível, assinatura limitada à menor retenção asset/evento, PNG real antes e negação após expiração real da assinatura.

Usuários são criados no Auth real, password sign-in AAL1, TOTP enroll/challenge/verify AAL2. Cookies são serializados pelo SDK SSR, não JWT de usuário forjado. Expiração aguarda access token real mais margem PostgREST; refresh usa token válido. Dois tenants com contratos Standard/VIP, nove eventos sintéticos cada, allowance QA local. Não testa webhook financeiro/billing completo nem prova todo o fluxo de entrada comercial de futuro cliente.

## Diferenças de plataforma e limites

- PostgreSQL17 puro não possui Supautils do Supabase hospedado. Membership LOCAL temporária do owner Storage permite apenas DDL de policies e é revogada antes do smoke; produção exige pré-flight do `supautils.policy_grants` já observado. Grant plataforma SELECT da tabela é instalado localmente antes de avaliar policies reais. Nenhuma aplicação recebe privilégio elevado.
- Catálogo reutiliza captura anterior public/private com histórico remoto reconfirmado, não snapshot atualizado completo; PG17.10 local vs17.6 remoto/ICU e versões locais Auth/Storage não são réplica exata dos serviços hospedados.
- HTTP loopback não prova Secure/SameSite/domínios compartilhados no navegador real. Antes do piloto operacional, verificar HTTPS autorizado com fixtures sintéticas, sem mudar DNS/Vercel de produção nesta rodada.
- URLs bearer já emitidas persistem até TTL após revogação; ACL é revalidada antes de nova emissão. Não há revogação instantânea.
- Tempos medidos são locais, não SLA/latência de produção. Dados/imagens de cliente não usados.

Resultados redigidos estão em `docs/benchmarks/assistant-v3-v2-integrated-*.json`. O manifesto genérico `docs/fixtures/assistant-integrated-smoke-manifest.example.json` e runner `scripts/smoke-assistant-v3-integrated.ts` continuam disponíveis para runtime autorizado. Marcadores desse runner não substituem checagem operacional de destino/chaves/custos. Não executar contra produção nem publicar tokens/URLs.
