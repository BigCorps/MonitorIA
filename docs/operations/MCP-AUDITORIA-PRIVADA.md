# Auditoria privada de vídeos da MonitorIA

## Entrega para revisão

Branch `codex/mcp-auditoria-privada`, baseada na `main` 30c7d40c9c8853244dec3bae7b3b6d71f39220c6 (PR 347).
**Escopo operacional da homologação atual: somente Codex.** Não cadastrar, autorizar ou configurar Claude. Os exemplos e testes com dois agentes permanecem para compatibilidade futura, não são instruções para ativação. Nesta homologação há duas autorizações, uma para Bom Preço e outra para Dreams Foods/Ideal Life, com perfis e cofres separados. Primeiro testar amostra representativa das três câmeras (incluindo uma venda multivídeo), depois o manifesto completo, sem corrigir resultados ou enviar notificações. A implementação nasce desativada. O endpoint público, as 17 ferramentas, as submissões, o hook OAuth público e as políticas de Storage existentes ficam intactos. A homologação externa depende da publicação controlada e da autorização real de cada cliente interno. Não cadastrar a funcionalidade em diretórios públicos.

### Superfícies novas

| Caminho | Finalidade |
| --- | --- |
| `/mcp/auditoria` | MCP privado HTTP sem estado. Exige bearer até para descoberta de ferramentas. |
| `/.well-known/oauth-protected-resource/mcp/auditoria` | Metadados RFC 9728 do recurso separado |
| `/.well-known/oauth-authorization-server/mcp/auditoria` | Metadados RFC 8414 do emissor privado com caminho |
| `/mcp/auditoria/authorize` | Consentimento com sessão web da MonitorIA. Sem parâmetros, permite revogar por agente. |
| `/mcp/auditoria/token` | Troca de código com PKCE S256 e autenticação do cliente confidencial |

O emissor privado usa a sessão Supabase existente para autenticar o responsável. Emite credenciais opacas exclusivas para o recurso privado, com hashes no banco. Não usa nem altera `mcp_oauth_grants`, `monitoria_mcp_readonly`, o hook de emissão de JWT ou os escopos públicos. Nenhum agente recebe chave administrativa. O backend usa o cliente administrativo existente apenas no servidor, nas consultas, autorização, auditoria e assinatura. As funções novas são invocadoras, com execução exclusiva do backend. As tabelas têm RLS, sem políticas para agentes ou usuários comuns.

## Antes da publicação

1. O agente da main deve revisar em ordem `20261218002353_private_video_audit.sql`, `20261218010158_video_audit_review_order.sql` e `20261218011121_video_audit_rotating_refresh.sql` em `supabase/migrations`. Executá-las primeiro em banco isolado. Conferir os privilégios, o esquema interno fora da lista de esquemas expostos e o cache do PostgREST. Nunca ativar a aplicação entre as migrações. Nenhum comando de deploy ou alteração de concessões faz parte deste pacote.
2. Manter `VIDEO_AUDIT_ENABLED` ausente enquanto configura. Definir `VIDEO_AUDIT_ORIGIN` para a origem HTTPS exata, sem caminho nem barra final. Em produção, usar `https://monitoria.cam`. Não incluir o recurso em manifests, ações públicas, índices ou descoberta de `/mcp`.
3. Cadastrar dois clientes **internos confidenciais separados**, cada um com callback exato obtido do próprio ambiente corporativo, sem query, fragmento, credenciais ou curingas. Usar apenas runtimes com cadastro estático, recurso RFC 8707, PKCE S256 e suporte a `client_secret_basic` ou `client_secret_post`. Não reutilizar o ID ou as credenciais dos plugins publicados. A regra geral exige HTTPS. Para o Codex CLI local há uma exceção exata de loopback IPv4 com porta fixa e caminho `/callback`. Não há cadastro dinâmico. Não flexibilizar o endpoint público.
4. Gerar dois segredos independentes de alta entropia no cofre corporativo, com pelo menos 32 bytes aleatórios cada, codificados em base64url. Cada runtime recebe só a credencial do próprio cliente via configuração segura. O servidor recebe apenas o SHA-256 hexadecimal da string exata do segredo, sem quebra de linha. Não enviar credenciais, códigos ou URLs assinadas em chats, argumentos do shell ou logs.
5. Gerar em cada ambiente uma chave de entrega RSA de pelo menos 3072 bits, exclusiva do agente. Guardar a privada no cofre do executor e enviar ao backend só a pública no formato DER SubjectPublicKeyInfo, codificada em Base64 sem quebras. Definir `VIDEO_AUDIT_CLIENTS_JSON` no backend. O formato abaixo é ilustrativo. Substituir todos os marcadores. Repetir uma entrada de `allow` por **usuário responsável, organização, unidade e câmera**, sem curingas. Usar identificadores UUID reais obtidos pelo administrador no cadastro da MonitorIA. Não conceder outras unidades da Dreams Foods. Os dois registros devem ter IDs e segredos diferentes.

```json
[
  {
    "agent": "codex",
    "id": "audit-codex-bigcorps-interno",
    "redirect": "http://127.0.0.1:47531/callback",
    "delivery_spki": "<SPKI Base64 do Codex>",
    "secret_sha256": "<64 hex>",
    "allow": [{"user":"<uuid>","org":"<uuid>","site":"<uuid>","camera":"<uuid>"}]
  },
  {
    "agent": "claude",
    "id": "audit-claude-bigcorps-interno",
    "redirect": "https://claude.ai/api/mcp/auth_callback",
    "delivery_spki": "<SPKI Base64 do Claude>",
    "secret_sha256": "<outros 64 hex>",
    "allow": [{"user":"<uuid>","org":"<uuid>","site":"<uuid>","camera":"<uuid>"}]
  }
]
```

6. Validar direitos atuais de monitoramento, pareamento e vídeo. A consulta fiscal respeita os vínculos e configurações PDV já ativos. Na integração local, conferir módulo, agente, zona e vigência. Na integração oficial, conferir filial, PDV e zona vigentes, sincronização e política de visibilidade. A autorização privada não habilita nenhum desses recursos. Uma zona histórica sem vínculo corrente idêntico fica indisponível por precaução.
7. Se houver tarifa conhecida, definir `VIDEO_AUDIT_EGRESS_USD_PER_GB` com preço decimal em USD por 1.000.000.000 bytes. Sem tarifa, o custo de tráfego positivo fica nulo. Não assumir uma franquia, preço ou desconto.
8. Após aprovação do responsável pelo ambiente, publicar e habilitar `VIDEO_AUDIT_ENABLED=true` apenas no ambiente destinado ao teste. Não habilitar por padrão em previews. Confirmar que a telemetria externa não captura headers, corpos, parâmetros sensíveis ou respostas assinadas.

## Conectores e entrega privada

| Campo | Codex | Claude |
| --- | --- | --- |
| Tipo | MCP Streamable HTTP privado | Conector personalizado remoto privado |
| Nome sugerido | MonitorIA Auditoria Codex | MonitorIA Auditoria Claude |
| URL e `resource` | `https://monitoria.cam/mcp/auditoria` | `https://monitoria.cam/mcp/auditoria` |
| ID proposto | `audit-codex-bigcorps-interno` | `audit-claude-bigcorps-interno` |
| Segredo | Valor do cofre do Codex, nunca o hash | Valor do cofre do Claude, nunca o hash |
| Callback | URL exata exibida pelo ambiente. Para o exemplo local, configurar a porta 47531 também no listener | `https://claude.ai/api/mcp/auth_callback` para o conector web |
| Escopo e método | `video_audit.read`, PKCE S256, Basic ou Post | `video_audit.read`, PKCE S256, Basic ou Post |

No [Codex CLI](https://developers.openai.com/codex/mcp), usar uma configuração privada por responsável. Exemplo para execução no mesmo computador do navegador, com o segredo injetado pelo cofre na configuração protegida. O callback de Codex Cloud pode ser diferente. Usar a URL exata emitida pelo ambiente e conferir a URL efetivamente enviada na autorização. Não copiar esse callback local para o Cloud.

```toml
[mcp_servers.monitoria_auditoria]
url = "https://monitoria.cam/mcp/auditoria"
scopes = ["video_audit.read"]
[mcp_servers.monitoria_auditoria.oauth]
client_id = "audit-codex-bigcorps-interno"
client_secret = "<injeção segura por cofre>"
callback_url = "http://127.0.0.1:47531/callback"
callback_port = 47531
```

No [Claude web](https://support.claude.com/en/articles/11175166), usar Configurações → Conectores → Adicionar conector personalizado. Preencher nome, URL e, em opções avançadas, o ID e segredo do cliente pré-registrado. Restringir a disponibilidade ao grupo interno. Validar o callback, os metadados de emissor com caminho e `resource` na autorização e na troca. Emissor e audiência são exatamente a URL privada, sem barra final. Se faltar o parâmetro em uma dessas duas etapas, recusar o fluxo. A renovação pode herdar somente a audiência originalmente vinculada. Outro recurso, segredo, cliente ou escopo falha. O teste de protocolo cobre os formatos documentados. Ainda é necessário testar os conectores reais.

Um conector que só lê o resultado textual das ferramentas não entrega MP4 ao executor. O cliente Python solicita `X-MonitorIA-Delivery: direct-storage-v1`. O cabeçalho evita assinatura acidental e não autentica. A ferramenta retorna `delivery`, um JWE compacto RSA-OAEP-256 e A256GCM para a chave do agente. O executor confere os IDs, decifra a URL só em memória e faz GET diretamente no Supabase. Não configurar o cabeçalho no chat. Nunca colocar chaves privadas no modelo ou na Vercel.

Se o Claude web ou o Codex hospedado não tiver ponte privada de arquivos, executar o cliente em um ambiente corporativo isolado acessível ao respectivo agente, por exemplo um diretório temporário protegido no computador com Claude Code ou Codex CLI. Nesse modo, cadastrar o callback HTTPS exato do executor confidencial correspondente em vez do callback do conector web, com novo consentimento. O executor faz o OAuth e recebe seus próprios tokens no cofre. Não extrair tokens do conector, nem copiar links para a conversa. Sem acesso privado ao diretório, manter o teste de interpretação pendente. Não compartilhar diretório de trabalho, credenciais ou notas entre agentes.

## Ação individual do responsável

1. No ambiente interno do Codex, configurar a conexão com `https://monitoria.cam/mcp/auditoria` usando o cliente confidencial do Codex e iniciar a autorização. O cliente deve gerar `state` imprevisível, validar a resposta e enviar `resource` com a URL completa tanto na autorização quanto na troca do código. Usar `response_type=code`, escopo privado único `video_audit.read` e PKCE S256.
2. Entrar na MonitorIA com conta `owner` ou `admin` da organização e concluir o MFA aplicável. Conferir o agente e o destino OAuth. Selecionar explicitamente a Intelbras 1 da unidade Caixa 1 e 2 na Bom Preço e, com a conta responsável da Dreams Foods, as câmeras CAIXA e ENTRADA da Ideal Life. Usar uma autorização por organização e agente, quatro no total, em perfis separados. Um consentimento não aceita organizações misturadas. Nenhuma câmera vem marcada.
3. Clicar **Autorizar auditoria de vídeo e conciliação fiscal**. O código só pode ser consumido uma vez em até 90 segundos. O acesso dura até uma hora. Cada novo consentimento autoriza renovação rotativa por até sete dias, prazo escolhido para o piloto. Uma troca invalida o acesso anterior. A reutilização de um refresh token consumido revoga aquela autorização. Nenhuma autorização antiga de uma hora recebe extensão automática. Ao fim do prazo, obter novo consentimento. Em suspensão de usuário, revogar também as sessões privadas. A troca e a renovação verificam a conta, e toda ferramenta revalida o escopo atual.
4. Repetir o fluxo no Claude com seu próprio cliente e autorização. A lista do servidor apenas limita as escolhas, sem conceder acesso por si mesma.
5. Para revogar, abrir `/mcp/auditoria/authorize` sem parâmetros com a conta que autorizou e clicar no botão de revogação do agente. Escolher a organização ou todas para aquele agente. O outro agente permanece separado. Para suspensão geral, desligar a flag. Remover o cliente da configuração também interrompe seu acesso. Antes de reativar configuração antiga, revogar as sessões ou aguardar o prazo máximo. A revogação impede novas assinaturas. O prazo do token não invalida por si só o cache do CDN. Arquivos já baixados precisam do controle local de retenção.

## Uso nos dois ambientes

Separar cofre, diretório privado, sessão e execução de cada agente. Na primeira homologação fixar 16/12/2026 completo em America/Sao_Paulo. Usar o mesmo dia, os mesmos identificadores e o mesmo conjunto de hashes para a comparação. Na rotina futura usar o dia civil anterior no mesmo fuso e retomar pendências. Conferir expiração antes de iniciar.

A ferramenta privada `get_evidence` exige `organization_id`, `site_id`, `camera_id` e `kind` igual a `event` ou `sale`. Não recebe caminhos nem nomes arbitrários de buckets.

- `action=list` recebe `from` inclusivo e `to` exclusivo em ISO com fuso para localizar intervalos sobrepostos. Para o dia de referência, usar as duas meias-noites consecutivas. Para pesquisa específica, usar `event_id` ou a tríade `branch_code`, `terminal_id` e `sale_id`, sem intervalo. Pedir até 100 por página e continuar com `after=next_after` até `null`, inclusive em páginas vazias. Cada consulta aceita até 31 dias. Não há teto acumulado. Repetir a consulta temporal por câmera complementar autorizada na mesma unidade.
- Consolidar por organização, filial, terminal e venda. Ordenar por `part_index`, conferir `part_count` e preservar as zonas de cada PDV. Repetir a consulta pela tríade para partes que cruzem a meia-noite. Não inferir evento novo a partir de sobreposição. Conservar falhas e ausências no inventário fiscal de origem. A ferramenta só devolve referências a vídeos íntegros segundo os metadados disponíveis. Cupons sem clipe válido continuam na conferência fiscal existente.
- `action=sign` recebe `audit_id` estável da execução e `file_id`. Assinar apenas no momento da leitura. Usar o arquivo na íntegra e conferir bytes e SHA-256. Cada tentativa de download deve solicitar uma nova URL. O cliente faz GET diretamente no host do Supabase Storage. O backend nunca busca nem transmite o MP4. Não enviar o bearer MCP ao Storage.
- `record_transfer` recebe `audit_id`, `transfer_id`, `outcome` (`verified` ou `failed`), `bytes` medidos ou nulos e `sha256` obrigatório para sucesso. Não reenviar o MP4. Repetir o mesmo recibo se perder a resposta. Em caso de falha de transferência, conservar a pendência e solicitar nova assinatura. Para arquivo já verificado localmente, usar `action=reuse` com `audit_id`, `file_id` e `cached_sha256` antes da leitura. A reutilização exige verificação anterior na mesma execução, principal, agente e câmera.
- `action=visual` recebe `audit_id`, `file_id`, `kind` e `visual` com `sha256`, `observation` e `checkpoints_ms` cronológicos. Usar `record_visual` unicamente após interpretação dos quadros. O texto fica no diretório privado do agente. O banco registra hash da observação, horário e vínculo imutável com a versão, operação e principal. O servidor valida a declaração e o recibo. Não comprova por si só que o agente viu os quadros.
- `action=fiscal` recebe `audit_id`, `kind=sale` e `file_id`. Exige recibo e registro visual da versão vigente de todas as partes da venda na mesma autorização lógica. Parte ausente, substituída ou expirada impede a liberação. Consultar só depois de registrar a leitura independente. O recorte fiscal omite dados de consumidores e respostas de modelos. Métodos de pagamento indisponíveis permanecem nulos.
- `transfer_summary` recebe `audit_id`, organização, unidade e câmera. Consolidar por agente. Os recibos são declarações do cliente validadas contra o arquivo esperado. O servidor não observa o GET direto. URL sem recibo representa tráfego desconhecido. Um terceiro que reutilize uma URL fora do cliente não gera um novo recibo. Para faturamento, reconciliar com logs de acesso e métricas do Storage sem exportar tokens.

### Cliente local

`scripts/video_audit_client.py` usa Python 3.11+ em Linux e a biblioteca `cryptography` para a entrega. O runtime fornece uma função `call(nome, argumentos)` que devolve o JSON do primeiro conteúdo textual do MCP por canal privado. Para um cliente confidencial interno que já recebe o bearer OAuth por cofre, `mcp_session(bearer)` implementa essa função para o recurso canônico. Não copiar o bearer de um plugin para o modelo. Se a plataforma não oferecer entrega privada do resultado da ferramenta ao ambiente de arquivos, registrar o impedimento e não imprimir links no histórico.

```python
from scripts.video_audit_client import inventory, obtain, record_visual, rotating_session
# vault() oferece contexto transacional exclusivo, durável e atômico.
call = rotating_session(client_id, client_secret, vault)
# camera contém organization_id, site_id e camera_id. run_id é um UUID fixo.
# root é um diretório temporário privado 0700 exclusivo deste agente e responsável.
for item in inventory(call, camera, "event", dia_fixado):
    path, transferred = obtain(call, root, agent, run_id, camera, "event", item, delivery_key=private_rsa_key)
    # Abrir path localmente com FFprobe e FFmpeg e revisar os quadros cronológicos.
```

O cliente não segue redirecionamentos. Valida host, caminho, tamanho e hash, mantém cópia original por SHA-256 sob bloqueio local e reenvia recibo pendente antes de tentar outra transferência. Usar o mesmo diretório durante a execução. Não incluir artefatos de cliente no Git. Limpar a área privada ao concluir e registrar as pendências sem links ou tokens.

O cofre mantém `client_id`, `resource`, `access_token`, `refresh_token` e `expires_at` em segundos Unix. Separar por agente e responsável. Serializar chamadas por sessão. A intenção de renovar é gravada antes da rede. Em falha ambígua, não reenviar token. Refazer consentimento e manter `audit_id` e cache. O cliente grava e sincroniza o recibo antes da publicação do MP4, repete a confirmação idempotente e retoma `.part` com nova assinatura e Range. Valida 206, Content-Range e hash final. Contabiliza só os novos bytes. Se Range falhar repetidamente, registrar a falha. Usar `restart_partial=True` apenas quando for impossível recuperar aquele prefixo. Para órfão anterior à migração só há reconciliação com emissão anterior idêntica sem versão, mantendo bytes desconhecidos.

## Manifesto cego e política de seleção

A referência de 16/12/2026 tem 516 vídeos de acontecimentos e 233 de vendas, 749 vínculos, 5.727.716.102 bytes e 744 conteúdos distintos por escopo. A primeira expiração registrada é 23/12 às 01h38min58s em Brasília. Vídeos de venda começam a expirar às 01h40min04s. Não estender vigências, copiar objetos ou alterar regras de limpeza sem base de tratamento, definição do prazo e autorização operacional. Se aprovado, limitar a retenção às versões do manifesto por organização, documentar responsável e data de descarte e verificar a remoção da extensão ao encerrar.

Recriar as mesmas listas diretamente em cada ambiente autorizado com `scripts/video_audit_manifest.py`. O arquivo real é privado e fica fora do Git. Cada item mantém câmera, unidade, evento ou venda, terminal, partes, zonas, intervalo, bytes e SHA. Nenhuma interpretação, quantidade fiscal, caminho ou URL. A impressão digital é o SHA-256 do JSON canônico sem quebra final.

| Recorte | Vínculos | Conteúdos | Bytes por agente sem repetição | SHA-256 do manifesto |
| --- | ---: | ---: | ---: | --- |
| Bom Preço | 377 | 377 | 3.059.835.099 | `33ed2d2c119692f7c68454fd33873b0de0155c7e5c7196d75fb0a549382b32cc` |
| Dreams Foods, Ideal Life | 372 | 367 | 2.661.221.449 | `f2c6be9b12d2ff9d1f2e46bd53aa2fa3a1f1258dce90b93c2243e4922e07615d` |
| Total | 749 | 744 | 5.721.056.548 | `09c166beb57ad47565d19edd65d80bee4ab5826e83f152a881bc6b61c70cf9ff` |

```python
from scripts.video_audit_manifest import collect, select_work
from scripts.video_audit_client import inventory
# pares contém (call, camera) de cada câmera, com a sessão correta por responsável
manifesto, corresponde = collect(pares, "2026-12-16", inventory, hash_do_recorte)
plano = select_work(manifesto, "pilot")
```

Se houver diferença de cobertura, conferir as permissões, vigências, objetos e vínculos. Manter o inventário acessível e registrar as lacunas. Não substituir a referência nem declarar conclusão. Na primeira homologação interpretar todos os originais, incluindo compatíveis. Registrar a leitura por contexto, consolidar vendas e comparar com a triagem somente após o registro visual. `triage_counts` separa verdadeiros e falsos positivos, falsos negativos, verdadeiros negativos e pendências por operação.

Após aprovação, o planejador local `select_work(manifesto, "daily", decisions, history, pending)` usa os estados finais já publicados pela MonitorIA. O executor interno deve fornecer por `operation(f)` os campos de triagem `final`, `requires_review`, `adverse` e, se existir, `new_indication_sha256` do indício concreto. Usar a decisão final consolidada, sem reutilizar estimativas substituídas. `history` mapeia operações concluídas aos hashes de indícios já tratados. Persistir o histórico e as pendências pelo responsável e agente. Não usar datas de execução como indício. Sem sinal conhecido, deixar pendente. Compatíveis ou auditados só retornam por novo indício. Retomar trabalho inacabado e solicitar complemento com `complement` somente por necessidade registrada. A ligação da rotina à triagem final, ao histórico persistente e ao agendamento de clientes ativos permanece condicionada à aprovação. Excluir testes encerrados e Mercado Teste.

## Validade do acesso direto

Manter `VIDEO_AUDIT_STORAGE_EXPIRY_VERIFIED` ausente até a validação no ambiente hospedado. A assinatura exige essa flag em `true`, o transporte privado e metadados `cacheControl=no-cache`. Os 749 objetos de referência tinham essa configuração. A [documentação do Smart CDN](https://supabase.com/docs/guides/storage/cdn/smart-cdn) alerta que o token pode expirar antes da cópia na borda. Não inferir expiração do CDN a partir do teste local.

O operador de homologação deve usar um MP4 sintético de até 2 MB no bucket privado de teste `audit-synthetic`, com a mesma política de cache, e passar uma URL nova de 60 segundos diretamente à entrada padrão de `python3 scripts/video_audit_expiry.py` por pipe privado. Nunca usar arquivos de clientes ou colar a URL em comandos. O teste exige sucesso inicial e repetido, retomada com Range, depois recusa específica por expiração para o mesmo endereço, Range e revalidação. Não usar cache-buster na verificação. Registrar presença de HIT, cabeçalhos de cache sanitizados e resultado. Se a borda continuar servindo o arquivo, ou a validação for inconclusiva, bloquear a emissão. Não interpor proxy da Vercel.

### Teste real pendente

- Executar a autorização e a leitura em cada runtime com o mesmo MP4 da Bom Preço e com os mesmos vídeos das duas câmeras da Ideal Life. Comparar IDs, hashes e bytes, mantendo interpretações em separado. Testar uma venda com mais de uma parte e conferir o terminal fiscal.
- Inspecionar os destinos de rede sem registrar a query. Confirmar que os bytes do vídeo saem do Storage, que a segunda leitura não transfere o mesmo conteúdo e que um novo agente não vê o cache do outro.
- Verificar duração e decodificação do arquivo completo com FFprobe e FFmpeg. Abrir quadros e registrar uma observação visual independente de cada ambiente. Não usar serviços de inferência.
- Verificar o erro em nova leitura direta da URL antiga depois do TTL, sem cache local. Não considerar HTTP 5xx ou falha de rede como prova de expiração. Confirmar nova assinatura apenas com autorização ativa. Revogar um agente, repetir a solicitação e confirmar que o outro segue autorizado.
- Em ambiente isolado, repetir os testes de usuário sem consentimento, organização indevida, exclusão, expiração, falta de assinatura e recusa de mutações. Não usar PUT, DELETE ou upload em arquivos de clientes.
- Comparar o resumo com o tráfego real. Informar bytes medidos, falhas, usos do cache, recibos ausentes e estimativa de egress separada de processamento, Vercel, impostos e IA. A estimativa não substitui a fatura.

## Validação de código e rollback

```sh
node --import tsx --test test/*mcp*.test.ts test/video-audit*.test.ts
python3 -m unittest discover -s test -p 'video_audit*_test.py' -v
npm run check
```

O teste de banco usa PGlite descartável. Os testes de protocolo simulam OAuth e Storage. O teste local usa MP4 sintético e FFmpeg. O teste adicional com Supabase Storage API v1.112.4 local e PostgreSQL 17 retornou 200, 200 e 206 antes do prazo. Aos 62 segundos houve três recusas HTTP 400 InvalidJWT por expiração. O ambiente local não possui Smart CDN. Para rollback operacional desligar a flag, revogar sessões na interface antes do desligamento se necessário e preservar o registro de acessos. Não remover políticas nem alterar o MCP público. Nenhuma rotina de análise, notificação ou reprocessamento faz parte deste pacote.


## Atualização operacional — 18/12/2026, 20h (Brasília)

Autorização do proprietário restrita à **homologação de descoberta privada**, sem consentimentos de clientes, emissão de credenciais, acesso a vídeos reais, mutações comerciais ou notificações.

- Migrações: os SHA-256 das três SQL aplicadas coincidiram integralmente com os arquivos originais. Somente o registro de versão foi reconciliado, atomicamente, de 20261218022051 para 20261218002353, de 20261218022105 para 20261218010158 e de 20261218022114 para 20261218011121. Nenhuma SQL foi reaplicada.
- Bucket `audit-synthetic`: privado, somente MP4 até 2.000.000 bytes, sem objetos restantes. A prova hospedada usou um vídeo gerado artificialmente (39.964 bytes, SHA-256 `bedbd457e6b448d46f40200b88e5072d28d48d31be74f3c16b7939b42f3dec9f`), sem mídia de cliente. A URL de 60s foi utilizada diretamente no Storage. Acesso sem assinatura negado (400); download frio 200 MISS, repetição 200 HIT, Range 206 HIT (39.959 bytes, Content-Range correto), conteúdo/hash idênticos. Após expiração +3s: 400 por expiração nas três tentativas (mesma URL, Range e Cache-Control:no-cache), CDN DYNAMIC. A prova confirma o comportamento observado no POP/ambiente ensaiado, não garante comportamento universal de todas as bordas. A função temporária de teste exigiu JWT e segredo efêmero e foi aposentada em versão inerte 410; o objeto foi removido, sem tocar buckets de clientes. Não houve Vercel na transferência do MP4. A API S3 direta (sem CDN) é alternativa condicional se ensaio posterior falhar; qualquer chave S3 administrativa permanece só no backend, nunca com o auditor.
- **Descoberta prévia:** `VIDEO_AUDIT_DISCOVERY_ONLY=true` e `VIDEO_AUDIT_ORIGIN=https://monitoria.cam`, mantendo `VIDEO_AUDIT_ENABLED` ausente ou exatamente `false` e assinatura real desligada. O recurso privado responde 401 com o challenge RFC 9728, e os dois documentos well-known retornam os metadados privados. A função de configuração que autoriza consentimento, troca/refresh e ferramentas continua retornando null, inclusive se existir cadastro prévio. Não há registro dinâmico; não altera o MCP público. Essa configuração permite ao Codex Cloud identificar o emissor/recurso corretos e capturar somente o redirect_uri exato emitido pelo runtime, sem emitir credenciais. Não registrar URL completa, state, challenge, códigos ou segredos. Não cadastrar callback presumido.
- A homologação hospedada ainda exige o callback real em cliente confidencial estático, recurso único RFC 8707, PKCE S256, teste sintético de troca/renovação e cofre durável em duas execuções independentes. Só depois preparar duas autorizações reais separadas do Codex: Bom Preço e Dreams Foods/Ideal Life. Manter as flags de auditoria/assinatura real desligadas até autorização explícita após os testes. Nenhuma autorização de Claude, correção comercial ou notificação automática.
- Rollback da descoberta: remover `VIDEO_AUDIT_DISCOVERY_ONLY` ou manter `false`, qualificar o deployment pelo coordenador e confirmar os 404 privados sem alterar a descoberta pública.
