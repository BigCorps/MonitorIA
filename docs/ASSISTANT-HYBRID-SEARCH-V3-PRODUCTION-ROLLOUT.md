# Pesquisa IA 3.0 — checkpoint operacional

Branch `feature/assistant-v3-production-rollout`, base `aa43be219adf32e2182fb6237633853127d4ddf7`.
Preservar suporte (`31712e1`, `aa43be2`), main, staging e Agent 1.0.3.
Este documento prepara a instalação; não autoriza nem registra ativação.
Fonte: preflight da issue #5, comentário `6109782787`, reinspecionado somente leitura.

## Pré-condições e estado observado

- Supabase `xwejfayeackbrilipgrj`: ACTIVE_HEALTHY, PG17.6, vector0.8.2,
  153 migrations/fingerprint `bd5a8c218e2171af91dcfe36f1744a4f`, zero embeddings,
  4.133 acontecimentos retidos, `events` 59.875.328 bytes. Ausência de sessões
  adicionais/esperas foi uma fotografia, não reserva de janela.
- `storage.objects` pertence a `supabase_storage_admin`; não conceder esse papel
  a `postgres`, nem alterar ownership. O executor deve confirmar no MESMO acesso
  `current_setting('supautils.policy_grants',true)` para `storage.objects`.
  Trata-se de GUC, não tabela. Preservar políticas existentes e acrescentar a
  restritiva prevista no bundle. Harness local não reproduz a extensão Supautils.
- Vercel: deployment atual READY conforme preflight, domínios canônicos verificados.
  Metadados truncados confirmam `CRON_SECRET` em production/preview, mas não
  comprovam `OPENAI_API_KEY`/flags. Não inferir ausência nem ler valores.
- Canário Meeting/Emerson identificado por consulta somente de identificadores.
  Manter o UUID em registro operacional privado (`MEETING_ORGANIZATION_ID`),
  fora do código; revalidar elegibilidade e confirmar escopo com proprietário
  antes de ativar.
- Backup físico diário de 11/10/2026 às 14:15:16 UTC confirmado pelo proprietário
  no painel; Restore disponível conforme issue #5, comentário 6111425896.
  Existência do backup não é bloqueador. Antes da instalação, confirmar operador
  autorizado, ponto/RPO aceito e janela de indisponibilidade. No Dashboard,
  Database > Backups > Restore exige confirmação operacional separada; não executar
  restauração nesta rodada. Escritas posteriores ao ponto recuperado podem ser perdidas.
  PITR não foi comprovado; não contratar serviço adicional.
  Backup do banco contém metadados de Storage, NÃO os arquivos. Não apagar ou
  substituir objetos na instalação/rollback. Confirmar retenção dos arquivos e
  acesso do operador à recuperação; não testar restauração em produção.

## Checkpoint HTTPS sintético reproduzível

```sh
work/native-venv/bin/python scripts/validate-assistant-integrated-local-v3.py \
  --input work --https-checkpoint
```

Usa exclusivamente usuários TOTP reais e imagens PNG geradas em Auth/PostgREST/
Storage/PG17 locais, duas instâncias Next, chaves locais efêmeras, OpenAI vazia,
flags/controles OFF. Proxy TLS ligado só a loopback, certificado de CA efêmera
com SANs monitoria.cam/vip.monitoria.cam; resolução apenas no cliente do teste.
Não modifica DNS, trust store global, produção, browser ou Vercel. Chaves,
sessões e certificados locais são removidos na finalização.

Confere confiança/hostname TLS (incluindo rejeição de CA desconhecida e hostname
errado), renovação SSR por HTTPS de sessões realmente expiradas, atributos
Secure/SameSite=Lax/Domain=.monitoria.cam/Path=/ e integração AAL1/AAL2, RLS,
organização/câmera, evidência privada, retenção, revogação e fallback lexical.
Etapas de consultas aguardam a janela real do limitador canônico antes de
prosseguir e renovam credenciais Auth; nunca apagam contadores nem elevam limites.
Rodada final: check, 634 testes e build web PASS; 244 verificações/casos reais
locais PASS (192 anteriores, 44 HTTPS, 2 cookies, 2 rejeições TLS, 4 atomicidade).
Credenciais/CA removidas e containers descartados. Nenhuma chamada paga.
Resultados sanitizados ficam em `docs/benchmarks/assistant-v3-production-rollout-results.json`.

**Limites:** cliente HTTP não comprova enforcement SameSite/compartilhamento de
cookies no navegador. Serviços Supabase locais permanecem em HTTP loopback e
não equivalem às versões hospedadas. O teste não comprova o binding do deployment
Vercel real. Este executor não tem segredos e a política de rede bloqueia os
hosts reais. Concluir o checkpoint de navegador/deployment em runtime autorizado,
sem exportar segredos nem usar contas/imagens dos clientes. Não tratar este
resultado local como aprovação do gate de produção.

## Bundle atômico revisado

```sh
python scripts/prepare-assistant-search-v3-activation.py --output work/activation-review
```

Hashes dos três arquivos SQL continuam os de
`docs/benchmarks/assistant-hybrid-v3-semantic-v2-migration-hashes.json`, sem alterar
nenhuma migration. Novo gerador serializa escrita em `schema_migrations` com
SHARE ROW EXCLUSIVE antes do guard. Confere 153/fingerprint/PG/vector, executa
três DDLs + três registros canônicos e verifica contagem156/fontes exatas ANTES
COMMIT. O gerador lê cada fonte uma única vez e emite `bundle-sha256.txt`; conferir
SHA256 do arquivo inteiro aprovado imediatamente antes da execução, não apenas
dos três SQLs. Bundle desta revisão:
`5aaff44e2fd6f743d5cef8aa01f8f51c63d77534d58b098e088f56dafe798357`. Testes locais cobrem escritor concorrente, registro adulterado e erro
no final: rollback completo, sem schema parcial nem histórico falso.

`lock_timeout=2s`, `statement_timeout=120s` por statement. O último não é limite
para a transação inteira: reservar janela acompanhada pelo operador, impedir
outros deploys/migration runners e combinar prazo máximo/cancelamento na mesma
conexão. A coluna gerada em events exige AccessExclusiveLock e pode reescrever
~57MiB: tempo no schema sintético não estima o bloqueio real. Falha/timeout aborta;
não aumentar timeout nem fazer retry automático.

Método proposto: operador/executor autorizado com conexão SQL existente e GUC
confirmada, UMA conexão e arquivo inteiro, por exemplo `psql -X -v ON_ERROR_STOP=on
"service=monitoria" -f work/activation-review/apply-reviewed.sql`. Serviço/segredos
ficam fora do repositório. Não executar este comando antes da autorização.
Não usar `--single-transaction` adicional, db push, execução parcial no editor,
nem três chamadas apply_migration que gerem versões diferentes. Este ambiente
não possui a conexão existente; confirmar o executor concreto antes da instalação.

## Sequência a autorizar (sem execução nesta preparação)

1. **Gate final:** backup/restauração, HTTPS real, executor/Storage GUC, janela,
   SHA do código/bundle/hashes e escopo Meeting confirmados. Registrar autorização
   específica para DDL, configuração, agendamento, gasto, backfill e canário.
2. **Schema:** aplicar bundle inteiro; reconsultar histórico156, fontes/hashes,
   RLS/MFA/Storage e ausência de drift. Flags, fila, backfill e automatic_enrollment
   continuam OFF. Verificar pesquisa lexical nas duas superfícies antes de prosseguir.
3. **Worker canário:** usar OPENAI_API_KEY existente no runtime, sem exportação;
   CRON_SECRET >=16 caracteres, mesma credencial no secret Actions
   MONITORIA_ASSISTANT_CRON_SECRET. Confirmar apenas binding/escopo, nunca valores.
   DB enabled=true, organization_ids somente UUID Meeting, backfill=false,
   automatic_enrollment=false, daily_token_limit=100000. Vercel flag
   MONITORIA_ASSISTANT_EMBEDDINGS_V3_ENABLED=true; consulta híbrida ainda OFF.
   Autorizar MONITORIA_ASSISTANT_WORKER_APPROVED=true no Actions somente após
   verificar endpoint/Bearer/401, um lote<=16/5min, deadline50s e lease/CAS.
4. **Retenção/backfill:** fixar FROM/TO UTC autorizados dentro da retenção;
   revisar dry-run `assistant-backfill-v3.ts --organization UUID --from ISO --to ISO
   --max-events 100`. Habilitar backfill temporariamente e usar --execute
   --approved-project xwejfayeackbrilipgrj apenas no runtime autorizado.
   Primeira rodada limitada100, medir consumo/reservas/cobertura antes de ampliar.
   RPC exclui eventos expirados/deletados e jobs/vetores atuais; não aplicar uma
   data fixa antiga como substituto da retenção. Desligar backfill ao terminar.
5. **Canário query:** após vetores text_version2/hash atuais, flag
   MONITORIA_ASSISTANT_HYBRID_V3_ENABLED=true, rollout=manual,
   MONITORIA_ASSISTANT_HYBRID_V3_ORGANIZATIONS=UUID Meeting. Validar perguntas
   operacionais consentidas e evidências reais sem criar corpus de QA com clientes:
   filtros, MFA/isolation, provenance lexical/semântica, contagens exatas,
   fallback e zero vs cobertura. Sem chamadas pagas de experimento adicional.
6. **Observação:** health.sql agregado + painéis Supabase/Vercel, p50/p95 HTTP/RPC,
   fallback/timeout, jobs/retries/reservas, custo e evidência errada. Stop imediato
   por quebra de autorização, escopo ampliado ou evidência incorreta; RPC p95<2s
   com margem. Não inferir SLA/recall real a partir das métricas sintéticas.
7. **Automático:** somente após canário aprovado, automatic_enrollment=true e
   MONITORIA_ASSISTANT_HYBRID_V3_ROLLOUT=automatic. Elegibilidade canônica cobre
   trial/Standard/VIP/cancelamento/grace/opt-out, revalidada por requisição;
   orçamento permanece global. O modo automático abrange organizações já
   elegíveis também, não apenas as futuras; confirmar esse alcance na autorização
   e contar elegíveis antes de ligar. Não cria backfill histórico automático.
   Validar onboarding sintético autorizado e novos eventos; não criar outro projeto Supabase pago.
8. **Rollback preparado:** busca global OFF, worker flag OFF, aprovação cron
   false; em transação autorizada DB enabled=false, backfill=false,
   automatic_enrollment=false, organization_ids='{}'. Preservar schema/histórico,
   filas/reservas e arquivos. Não remover migrations ou dados. Revalidar lexical
   e indisponibilidade segura de consultas incompatíveis. Sem deploy manual.

## Custo e encerramento

Referência embeddings US$0,02/milhão: 100k tokens/dia ≈US$0,002/dia (worker),
sem infraestrutura, IA de resposta ou query embeddings. Reservas por bytes são
conservadoras; retries incertos não são reembolsados. 16/5min são no máximo4.608
**tentativas**/dia antes do orçamento/retries; 4.133 retidos não prometem conclusão
em um dia. Embeddings de pergunta seguem limite até três por requisição e custo
próprio: monitorar separadamente. Sem aumento automático de orçamento.

Não encerrar issue #5 enquanto schema, scheduler, vetores, semântica real,
HTTPS, isolamento/evidência, inclusão automática e rollback não estiverem
comprovados em produção. Aprovação do código não autoriza operação por si só.

## Revalidação em 11/10/2026 após PR #11

Main auditada: `c7e13aec8a9935fa772f195685ea3f58728c83e1`. Preflight somente
leitura reconfirmou PG17.6/vector0.8.2, 153 migrations com o mesmo fingerprint,
zero embeddings e nenhuma das três migrations instalada. Executor MCP possui
privilégios compatíveis e GUC de Storage; isso não comprova um executor concreto
de arquivo inteiro na mesma conexão. Nenhuma migration ou configuração foi executada.

O proprietário autorizou contas, organizações e imagens sintéticas temporárias
nos ambientes reais. Não foram criadas: o runtime atual não tem segredos/bindings
e bloqueia os hosts reais; o proprietário informou não conseguir disponibilizar
outro runtime nesta rodada. GET por connector não comprova Auth/MFA, cookies SSR,
isolamento ou Storage autenticados. O checkpoint HTTPS real continua pendente,
com registro dos IDs criados e limpeza exclusivamente desses recursos ao final.

Bloqueadores operacionais: checkpoint HTTPS autenticado Standard/VIP; bindings
existentes de OpenAI/cron confirmados sem revelar valores; executor atômico concreto,
janela acompanhada e recuperação acordada; autorização operacional específica.
Não habilitar worker, backfill, flags ou inclusão automática antes desses gates.
