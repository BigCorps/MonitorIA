# Revisão visual independente no Codex

O módulo local `scripts/video_audit_review.py` organiza a leitura, a conciliação e o relatório por operação. Use o [guia do MCP privado](MCP-AUDITORIA-PRIVADA.md) para obter a sessão e as evidências autorizadas. O módulo recebe as funções de acesso existentes e funciona sem chamadas de inferência.

## Iniciar ou retomar uma execução

Use um diretório privado `0700` por responsável. Preserve o diretório, o identificador UUID da auditoria, o manifesto cego e, se houver, a seleção do dia. O manifesto completo serve para a primeira homologação. A seleção diária vem do planejador de triagem descrito no guia do MCP. Mantenha o arquivo original e os quadros no diretório privado.

```python
# Execute com scripts/ no PYTHONPATH.
from pathlib import Path

from video_audit_client import durable_json
from video_audit_review import Review

# manifesto é o inventário validado pelo cliente.
# call e delivery_key vêm da sessão privada do responsável.
revisao = Review(Path(diretorio_privado), audit_id, "codex", manifesto)
for caso, arquivos in revisao.cases().items():
    for arquivo in arquivos:
        file_id = arquivo["file_id"]
        if revisao.resume_visual(caso, file_id, call, delivery_key):
            continue
        video, bytes_novos = revisao.acquire(caso, file_id, call, delivery_key)
        indice = revisao.inspect(caso, file_id, video, every_ms=2000)
        # Abra os PNGs conforme a ordem de index.json. Veja o detalhe quando necessário.
        # Depois de interpretar de fato, preencha a nota e grave com save_visual().
```

Ao retomar, `resume_visual` resolve uma anotação cuja confirmação foi interrompida. `acquire` valida a autorização vigente e reutiliza um arquivo de hash conferido no mesmo escopo e auditoria. A rotina existente também preserva o download parcial. Um erro transitório fica pendente. Se o arquivo se tornar permanentemente indisponível, use `mark_unavailable(caso, motivo)`. A falta do arquivo aparece no relatório separada daquilo que foi efetivamente observado.

## Interpretar os quadros

- Comece do início e avance até o último quadro disponível. O padrão de 2 segundos serve para orientação. Para aproximação do leitor, troca de mãos, armazenamento na sacola, devolução ou mudança de plano, abra o MP4 ou extraia uma janela mais densa. Por exemplo, use `revisao.inspect(caso, file_id, video, start_ms=4200, end_ms=6800, every_ms=100)` para inspecionar de 4,2 s a 6,8 s. O índice informa o instante do quadro decodificado. Os PNGs preservam a resolução decodificada. A amostragem não substitui o exame de ações rápidas e não impõe teto de quadros.
- Na Ideal Life, estabeleça esquerda e direita a partir da orientação da imagem original e descreva a posição do leitor, balcão, tela ou outra referência fixa visível. Registre a posição em que a ação ocorreu. Se os dois caixas estiverem ativos e não der para atribuir a ação a um deles, marque `ambos` ou `inconclusivo`. Em câmeras sem vista do balcão, marque `não visível`. Confirme a correspondência da posição com o identificador físico do terminal antes de atribuir uma venda. O lado visto na câmera não autoriza inferir um ID fiscal. Em ângulos diferentes, descreva a referência física de cada câmera, pois esquerda e direita podem se inverter.
- Descreva a ação visível e a diferença entre manipulação, aproximação do leitor, ensacamento e devolução. Uma aproximação do leitor sozinha não comprova registro ou pagamento. Marque oclusões, cortes, lapsos e limitações de sincronização. Preserve o deslocamento do quadro no arquivo como referência principal. O horário estimado em Brasília usa a origem temporal do clipe e pode divergir do relógio da câmera ou do PDV.

Uma nota por arquivo contém o SHA-256 do manifesto, a cobertura, o terminal e os registros. Exemplo sintético.

```python
nota = {
    "sha256": sha256_do_arquivo,
    "cobertura": "suficiente",
    "limitacao": "",
    "terminal": {
        "lado": "esquerda",
        "referencia": "Leitor junto à divisória amarela do balcão",
        "offset_ms": 4200,
    },
    "registros": [{
        "id": "r1",
        "offset_ms": 4500,
        "acao": "ensacado",
        "descricao": "Pacote azul passa da mão direita para a sacola.",
    }],
}
revisao.save_visual(caso, file_id, video, nota, call)
```

Registre também ocorrências sem produto visível com uma descrição e um horário. Ações de produto usadas na contagem incluem `apresentado`, `manuseado`, `aproximado_do_leitor`, `ensacado` e `devolvido`. Ações como `sem_produto_visivel` documentam a observação sem acrescentar item. Use `cobertura="parcial"` e descreva a limitação sempre que o vídeo não sustentar a conclusão.

## Consolidar e comparar

Examine todos os trechos do mesmo terminal e operação. Na sobreposição cronológica, reúna as observações do mesmo produto em uma ficha com justificativa. Use continuidade do movimento, aparência e posição. Cor semelhante sozinha não confirma identidade. Se a continuidade ficar ambígua, preserve os registros e use `identity_complete=False`. O relatório deixa a contagem em branco quando faltam partes, há uma lacuna de cobertura ou sobram observações de produto sem vínculo. A contagem representa produtos visualmente distintos na operação. Separe quantos foram devolvidos ou pareciam efetivamente sair depois de examinar as suas ações e o cupom.

```python
fichas = [{
    "id": "p1",
    "referencias": [[arquivo_1, "r1"], [arquivo_2, "r1"]],
    "justificativa": "O mesmo pacote azul vai para a sacola no ponto comum aos dois trechos.",
}]
revisao.finalize_visual(
    caso, fichas, identity_complete=True, reason="Continuidade de ponta a ponta conferida.",
    terminal_required=True,  # Quando a conclusão depender da atribuição ao caixa.
)
contexto = revisao.context(caso, load_original, call)
revisao.compare(
    caso, "Análise corrigida", "A MonitorIA contou duas vezes a ação sobreposta.",
    terminal_mapping={
        "lado": "esquerda", "terminal_id": "PDV-EXEMPLO",
        "fonte": "Identificador conferido na configuração autorizada da unidade",
    },
)
durable_json(revisao.run / "relatorio.json", revisao.report())
```

`load_original` é uma função de leitura do resultado canônico já exibido pela MonitorIA, ou de um extrato autorizado desse resultado. Forneça-a separadamente do manifesto e associe o resultado à organização, unidade, câmera e operação. A função só é chamada depois de gravar a análise independente. No fluxo de vendas, `context` pede os dados fiscais pelo MCP para vendas com todas as partes. O caso guarda a leitura inicial, os horários e a comparação sem editar os resultados da MonitorIA.

Confira terminal, zona, horário, produtos, cancelamentos, estornos e sincronização. Destaque o que divergiu, qual evidência sustenta a diferença e o que ainda precisa de outro ângulo. Se a cobertura, a identificação dos itens ou o terminal necessário não forem confiáveis, use **Evidência insuficiente**. Uma conclusão que dependa do caixa exige indicar a fonte do vínculo físico com o terminal. Use **Pendente de conclusão** se ainda houver evidência a obter. O relatório inclui um caso por operação, referências por câmera e totais de revisão. Preserve-o em local privado.
