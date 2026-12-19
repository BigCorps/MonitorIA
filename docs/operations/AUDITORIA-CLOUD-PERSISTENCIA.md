# Persistência da auditoria diária no Codex Cloud

## Evidência disponível

- O Chrome compartilhado do Cloud concluiu a autorização de um emissor sintético com PKCE S256 e retorno exato a `http://127.0.0.1:47531/callback`. O listener recebeu uma navegação do navegador, validou o retorno e trocou o código. O teste levou a uma página final sem parâmetros OAuth.
- O ensaio OAuth do PR usa processos separados no mesmo executor. Um processo recupera a autorização após a expiração, renova a sessão e grava o novo par no cofre. Outro abre a entrada atualizada. O emissor fica ativo durante essa execução local.
- O ensaio de checkpoints inicia um novo processo em um diretório vazio, restaura um caso concluído e recupera uma anotação interrompida. Os dois trechos sintéticos com o mesmo SHA-256 geram um objeto cifrado. A restauração transfere uma cópia pelo cache, sem assinar ou baixar novamente o original. A restauração repetida no mesmo diretório já tem o MP4 e transfere zero bytes de mídia.
- Este ambiente padrão tinha rede funcional, sem bindings de segredos, variáveis de runtime ou identidades de saída. A disponibilidade do Personal vault na conta e a persistência entre tarefas distintas ainda precisam ser verificadas com um ambiente publicado e duas tarefas Cloud. A sessão não ofereceu criação de tarefas por conector. A consulta de tarefas pelo CLI retornou HTTP 401 com a autenticação instalada, então não houve lançamento de uma segunda tarefa por esse caminho.

## Recursos do Cloud

O **Personal vault** guarda valores por pessoa, no workspace, e entrega apenas os valores pedidos pelo ambiente selecionado. O status do executor mostra bindings efetivos e sua disponibilidade. Ele não lista o conteúdo ou comprova que a aba Personal vault está habilitada para a conta. Valores pessoais não são compartilhados ao publicar um ambiente.

Um **Network Secret** chega ao programa como placeholder. O proxy troca esse valor por uma credencial apenas nas solicitações elegíveis ao destino HTTPS autorizado na porta 443. Use-o para autenticar a chamada ao broker de estado, com destino e privilégios limitados. A chave de cifragem em memória tem outra finalidade. Para a prova sintética, uma variável direta com uma chave de teste ou um provedor corporativo autorizado pode fornecer a chave separadamente. Valide explicitamente que o mecanismo também funciona com a identidade que executará os agendamentos.

Uma nova tarefa recebe a base publicada do ambiente. A mesma tarefa pode conservar os próprios arquivos. A publicação do setup e a retenção de caches de dependências não oferecem um volume compartilhado com as escritas de tarefas anteriores. A validação exige dois identificadores de tarefa distintos, um diretório local novo na segunda e uma prova de leitura do estado remoto.

Fonte [Cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environments.md).

## Alternativa para a infraestrutura existente

Use o Supabase existente para guardar objetos cifrados em um bucket privado separado e a revisão atual de cada auditoria em uma tabela privada. Um broker com a infraestrutura já autorizada pode validar a autorização, a finalidade e o escopo em cada acesso. O broker recebe uma credencial restrita ao auditor, que pode ser injetada por Network Secret. As credenciais administrativas permanecem no backend.

O adaptador `AuditCheckpoint` faz a seleção por manifesto e a cifragem autenticada no executor. Por padrão, inclui as notas de auditoria permitidas. A opção de mídia exige indicação de trecho interrompido, autorização específica, justificativa e prazo. O broker deve aplicar a expiração física e de leitura do objeto. A entrada de OAuth fica no cofre separado. Os objetos são identificados pelo hash do conteúdo cifrado, com autenticação adicional de organização, responsável, auditoria, agente e manifesto. O adaptador exige um verificador de acesso atual para publicar ou restaurar. A credencial de acesso ao broker e a chave de cifragem são distintas.

Um transporte para o Supabase deve fornecer `put_immutable(nome, bytes)` e `get(nome, max_bytes=...)` somente no namespace de auditoria autorizado, com limite de leitura. A segunda execução obtém do broker o último identificador confirmado. O broker deve publicar o próximo identificador com comparação da revisão anterior, após todos os objetos estarem gravados. Uma revisão concorrente precisa ser restaurada e conferida antes de nova tentativa. Reserve uma política de retenção para objetos abandonados, notas e mídia cifrada.

Para OAuth em armazenamento remoto, mantenha uma linha por cliente, audiência, organização e responsável, com versão e atualização condicional. Grave a intenção de renovação antes da chamada e persista o par rotacionado antes de usar o novo acesso. Um segundo trabalhador deve respeitar uma rotação em curso. Se o resultado ficar ambíguo após consumir o refresh, preserve a marca e solicite nova autorização de teste em vez de reenviar o refresh anterior. O `FileVault` atual depende de um volume com `flock`; provar a persistência de checkpoints em objetos não substitui a validação desse contrato para o cofre.

O [roteiro do ambiente MonitorIA Auditoria](AUDITORIA-CLOUD-HOMOLOGACAO.md) especifica a publicação, as variáveis e os vínculos da prova. A cópia remota reduz downloads do Storage original e evita repetir análise já confirmada. Uma tarefa em máquina nova ainda precisa transferir a cópia cifrada quando houver uma revisão pendente que dependa do vídeo. Meça separadamente o download de origem e a restauração do cache. Com volume compartilhado validado, ambas as tarefas podem reutilizar diretamente o arquivo. O ensaio de checkpoint local usa arquivos cifrados em um repositório de teste, e a integração com o Supabase hospedado segue pendente.

## Próximo ensaio entre tarefas hospedadas

1. Disponibilizar um ambiente Cloud publicado de teste com uma identidade de execução definida, um binding sintético para o broker e um meio separado de fornecer a chave. O auditor recebe apenas a credencial delimitada e a chave de teste autorizada.
2. Manter o emissor sintético em um serviço existente isolado, com endereço e estado de teste estáveis enquanto as duas tarefas rodam. Se o transporte de teste mantiver a audiência de loopback, estabelecer um encaminhamento explicitamente autorizado em ambas as tarefas para o mesmo emissor. O callback de navegador continua no listener fixo da primeira tarefa. O fixture do teste em processo não permanece acessível após a tarefa terminar.
3. Na primeira tarefa, revisar apenas MP4 sintético, gravar um checkpoint concluído, deixar uma nota interrompida, salvar a sessão OAuth e encerrar. Registrar IDs de tarefas, revisões e contadores, sem URLs de autorização, tokens ou estados.
4. Na segunda tarefa, a partir de diretório vazio, restaurar a revisão autenticada, comprovar que passou o vencimento do primeiro acesso, fazer uma única rotação e concluir a nota pendente. Verificar acesso sintético, gravação do novo par, ausência de nova assinatura para a mídia em cache e impossibilidade de ler outra auditoria.
5. Abrir outra sessão do verificador para comprovar leitura do par rotacionado. Exercitar revogação e falha parcial no destino de teste. A auditoria comercial continua condicionada à aprovação depois do ensaio.
