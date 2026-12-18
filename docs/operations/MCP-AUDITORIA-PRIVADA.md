# Auditoria privada de vídeos da MonitorIA

## Entrega para revisão

Branch `codex/mcp-auditoria-privada`, baseada na `main` a4ca15fdbfdd110b148c40dbc6898c87272d3b22.
A implementação nasce desativada. O endpoint público, as 17 ferramentas, as submissões, o hook OAuth público e as políticas de Storage existentes ficam intactos. A homologação externa depende da publicação controlada e da autorização real de cada cliente interno. Não cadastrar a funcionalidade em diretórios públicos.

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

1. O agente da main deve revisar a migração `supabase/migrations/20261218002353_private_video_audit.sql`, conferir os tipos e privilégios no ambiente de homologação e executá-la primeiro em banco isolado. Nenhum comando de deploy ou alteração de concessões faz parte deste pacote.
2. Manter `VIDEO_AUDIT_ENABLED` ausente enquanto configura. Definir `VIDEO_AUDIT_ORIGIN` para a origem HTTPS exata, sem caminho nem barra final. Em produção, usar `https://monitoria.cam`. Não incluir o recurso em manifests, ações públicas, índices ou descoberta de `/mcp`.
3. Cadastrar dois clientes **internos confidenciais separados**, cada um com callback HTTPS exato obtido do próprio ambiente corporativo, sem query, fragmento, credenciais ou curingas. Usar apenas runtimes com cadastro estático, recurso RFC 8707, PKCE S256 e suporte a `client_secret_basic` ou `client_secret_post`. Não reutilizar o ID ou as credenciais dos plugins publicados. Se o runtime só aceitar registro dinâmico ou callbacks locais, a integração desse runtime ainda precisa de validação. Não flexibilizar o endpoint público.
4. Gerar dois segredos independentes de alta entropia no cofre corporativo, com pelo menos 32 bytes aleatórios cada, codificados em base64url. Cada runtime recebe só a credencial do próprio cliente via configuração segura. O servidor recebe apenas o SHA-256 hexadecimal da string exata do segredo, sem quebra de linha. Não enviar credenciais, códigos ou URLs assinadas em chats, argumentos do shell ou logs.
5. Definir `VIDEO_AUDIT_CLIENTS_JSON` no backend. O formato abaixo é ilustrativo. Substituir todos os marcadores. Repetir uma entrada de `allow` por **usuário responsável, organização, unidade e câmera**, sem curingas. Usar identificadores UUID reais obtidos pelo administrador no cadastro da MonitorIA. Não conceder outras unidades da Dreams Foods. Os dois registros devem ter IDs e segredos diferentes.

```json
[
  {
    "agent": "codex",
    "id": "audit-codex-bigcorps-interno",
    "redirect": "https://codex.example.invalid/callback",
    "secret_sha256": "<64 hex>",
    "allow": [{"user":"<uuid>","org":"<uuid>","site":"<uuid>","camera":"<uuid>"}]
  },
  {
    "agent": "claude",
    "id": "audit-claude-bigcorps-interno",
    "redirect": "https://claude.example.invalid/callback",
    "secret_sha256": "<outros 64 hex>",
    "allow": [{"user":"<uuid>","org":"<uuid>","site":"<uuid>","camera":"<uuid>"}]
  }
]
```

6. Validar direitos atuais de monitoramento, pareamento e vídeo. A consulta fiscal respeita os vínculos e configurações PDV já ativos. Na integração local, conferir módulo, agente, zona e vigência. Na integração oficial, conferir filial, PDV e zona vigentes, sincronização e política de visibilidade. A autorização privada não habilita nenhum desses recursos. Uma zona histórica sem vínculo corrente idêntico fica indisponível por precaução.
7. Se houver tarifa conhecida, definir `VIDEO_AUDIT_EGRESS_USD_PER_GB` com preço decimal em USD por 1.000.000.000 bytes. Sem tarifa, o custo de tráfego positivo fica nulo. Não assumir uma franquia, preço ou desconto.
8. Após aprovação do responsável pelo ambiente, publicar e habilitar `VIDEO_AUDIT_ENABLED=true` apenas no ambiente destinado ao teste. Não habilitar por padrão em previews. Confirmar que a telemetria externa não captura headers, corpos, parâmetros sensíveis ou respostas assinadas.

## Ação individual do responsável

1. No ambiente interno do Codex, configurar a conexão com `https://monitoria.cam/mcp/auditoria` usando o cliente confidencial do Codex e iniciar a autorização. O cliente deve gerar `state` imprevisível, validar a resposta e enviar `resource` com a URL completa tanto na autorização quanto na troca do código. Usar `response_type=code`, escopo privado único `video_audit.read` e PKCE S256.
2. Entrar na MonitorIA com conta `owner` ou `admin` da organização e concluir o MFA aplicável. Conferir o agente e o destino OAuth. Selecionar explicitamente a Intelbras 1 da unidade Caixa 1 e 2 na Bom Preço e, com a conta responsável da Dreams Foods, as câmeras CAIXA e ENTRADA da Ideal Life. Se os responsáveis forem distintos, manter conexões independentes por responsável. Nenhuma câmera vem marcada.
3. Clicar **Autorizar auditoria de vídeo e conciliação fiscal**. O código só pode ser consumido uma vez em até 90 segundos. A sessão dura até uma hora a contar do consentimento. Renovar pelo mesmo fluxo. Não há refresh token neste piloto.
4. Repetir o fluxo no Claude com seu próprio cliente e autorização. A lista do servidor apenas limita as escolhas, sem conceder acesso por si mesma.
5. Para revogar, abrir `/mcp/auditoria/authorize` sem parâmetros com a conta que autorizou e clicar no botão de revogação do agente. Todas as sessões desse usuário para aquele cliente são encerradas. Para suspensão geral, desligar a flag. Remover o cliente da configuração também interrompe seu acesso. Antes de reativar configuração antiga, revogar as sessões ou aguardar o prazo máximo. URLs já entregues podem continuar utilizáveis por até 60 segundos. Arquivos já baixados precisam do controle local de retenção.

## Uso nos dois ambientes

Separar cofre, diretório privado, sessão e execução de cada agente. Fixar uma vez o dia civil anterior em America/Sao_Paulo. Usar o mesmo dia, os mesmos identificadores e o mesmo conjunto de hashes para a comparação. A pendência original de 16/12/2026 deve ficar identificada separadamente se o dia de execução mudar. Conferir expiração antes de iniciar.

A ferramenta privada `get_evidence` exige `organization_id`, `site_id`, `camera_id` e `kind` igual a `event` ou `sale`. Não recebe caminhos nem nomes arbitrários de buckets.

- `action=list` recebe `from` inclusivo e `to` exclusivo em ISO com fuso para localizar intervalos sobrepostos. Para o dia de referência, usar as duas meias-noites consecutivas. Para pesquisa específica, usar `event_id` ou a tríade `branch_code`, `terminal_id` e `sale_id`, sem intervalo. Pedir até 100 por página e continuar com `after=next_after` até `null`, inclusive em páginas vazias. Cada consulta aceita até 31 dias. Não há teto acumulado. Repetir a consulta temporal por câmera complementar autorizada na mesma unidade.
- Consolidar por organização, filial, terminal e venda. Ordenar por `part_index`, conferir `part_count` e preservar as zonas de cada PDV. Repetir a consulta pela tríade para partes que cruzem a meia-noite. Não inferir evento novo a partir de sobreposição. Conservar falhas e ausências no inventário fiscal de origem. A ferramenta só devolve referências a vídeos íntegros segundo os metadados disponíveis. Cupons sem clipe válido continuam na conferência fiscal existente.
- `action=sign` recebe `audit_id` estável da execução e `file_id`. Assinar apenas no momento da leitura. Usar o arquivo na íntegra e conferir bytes e SHA-256. Cada tentativa de download deve solicitar uma nova URL. O cliente faz GET diretamente no host do Supabase Storage. O backend nunca busca nem transmite o MP4. Não enviar o bearer MCP ao Storage.
- `record_transfer` recebe `audit_id`, `transfer_id`, `outcome` (`verified` ou `failed`), `bytes` medidos ou nulos e `sha256` obrigatório para sucesso. Não reenviar o MP4. Repetir o mesmo recibo se perder a resposta. Em caso de falha de transferência, conservar a pendência e solicitar nova assinatura. Para arquivo já verificado localmente, usar `action=reuse` com `audit_id`, `file_id` e `cached_sha256` antes da leitura. A reutilização exige verificação anterior na mesma execução, principal, agente e câmera.
- `action=fiscal` recebe `kind=sale` e `file_id`. Consultar só depois de registrar a leitura independente. O recorte fiscal omite dados de consumidores e respostas de modelos. Métodos de pagamento indisponíveis permanecem nulos.
- `transfer_summary` recebe `audit_id`, organização, unidade e câmera. Consolidar por agente. Os recibos são declarações do cliente validadas contra o arquivo esperado. O servidor não observa o GET direto. URL sem recibo representa tráfego desconhecido. Um terceiro que reutilize uma URL fora do cliente não gera um novo recibo. Para faturamento, reconciliar com logs de acesso e métricas do Storage sem exportar tokens.

### Cliente local

`scripts/video_audit_client.py` usa Python 3.11+ em Linux. O runtime fornece uma função `call(nome, argumentos)` que devolve o JSON do primeiro conteúdo textual do MCP por canal privado. Para um cliente confidencial interno que já recebe o bearer OAuth por cofre, `mcp_session(bearer)` implementa essa função para o recurso canônico. Não copiar o bearer de um plugin para o modelo. Se a plataforma não oferecer entrega privada do resultado da ferramenta ao ambiente de arquivos, registrar o impedimento e não imprimir links no histórico.

```python
from scripts.video_audit_client import inventory, obtain
# camera contém organization_id, site_id e camera_id. run_id é um UUID fixo.
# root é um diretório temporário privado 0700 exclusivo deste agente e responsável.
for item in inventory(call, camera, "event", dia_fixado):
    path, transferred = obtain(call, root, agent, run_id, camera, "event", item)
    # Abrir path localmente com FFprobe e FFmpeg e revisar os quadros cronológicos.
```

O cliente não segue redirecionamentos. Valida host, caminho, tamanho e hash, mantém cópia original por SHA-256 sob bloqueio local e reenvia recibo pendente antes de tentar outra transferência. Usar o mesmo diretório durante a execução. Não incluir artefatos de cliente no Git. Limpar a área privada ao concluir e registrar as pendências sem links ou tokens.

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
python3 test/video_audit_client_test.py -v
npm run check
```

O teste de banco usa PGlite descartável. Os testes de protocolo simulam OAuth e Storage. O teste local usa MP4 sintético e FFmpeg. Não há comprovação de tráfego real nesses testes. Para rollback operacional desligar a flag, revogar sessões na interface antes do desligamento se necessário e preservar o registro de acessos. Não remover políticas nem alterar o MCP público. Nenhuma rotina de análise, notificação ou reprocessamento faz parte deste pacote.
