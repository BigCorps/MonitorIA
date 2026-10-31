# Continuidade de objetos entre zonas — mecanismo, testes e resultado no caso real LIFE/IDEAL

**Conclusão:** o mecanismo está implementado e testado, mas o caso real de 30/10/2026 permanece
**`inconclusive`** (`identityEstablished=false`, `unitsComparable=false`, quantidades nulas). Isso não é
falta de implementação: as provas exigidas não existem nas imagens disponíveis nem no contrato atual de
captura. Nenhum vínculo fiscal, venda fictícia ou atribuição ao caixa vizinho é produzido.
Sem reconhecimento facial, biometria ou identificação de funcionários.

## Mecanismo (`src/pdv-legal/object-continuity.ts`)

Avaliador determinístico, independente do detector, sobre **uma única linha do tempo de decoder**:

- **Quadros imutáveis:** `frameId` único, PTS estritamente crescente, SHA-256 por quadro; observações só
  podem citar quadros decodificados. Qualquer violação → `invalid_timeline`.
- **Identidade:** o mesmo track local seguido quadro a quadro da zona de serviço A até a B.
  Nunca por aparência, cor, proximidade isolada, tempo isolado, pessoa ou atividade do terminal.
- **Histerese:** ≥ 3 observações consecutivas em cada zona — blob oscilando sobre a borda quase comum
  LIFE/IDEAL (v5) **não** gera transferência nem dupla contagem.
- **Perda de quadros:** quadro não decodificado ou salto de PTS > 250 ms dentro do intervalo → `frame_loss`.
- **Movimento:** deslocamento > 0,8 (unidades normalizadas)/s entre observações → `implausible_motion`
  (troca de identidade).
- **Oclusão:** lacuna > 1 s → `occlusion_too_long`; qualquer outro objeto capaz de ocupar o lugar durante a
  lacuna → `ambiguous_occlusion`. Observações sob máscaras `ignore` não são evidência (contam como oclusão).
- **Unicidade:** outro objeto a ≤ 0,06 em qualquer quadro observado → `similar_object_nearby`
  (garrafas semelhantes; trajetórias que se cruzam).
- **Visibilidade:** < 80 % desde o início da permanência na origem → `low_visibility`.
- **Quantidade:** sacola/grupo/blob mesclado (`kind≠item` ou `merged`) pode ter trajetória mas
  **unidades desconhecidas** (`grouped_or_bagged`).
- **Homologação:** sem `homologationReference` do detector/tracker o resultado é apenas candidato
  (`detector_not_homologated`).
- **Auditoria:** digest canônico da entrada, versão da ROI, lacunas da linha do tempo e a cadeia
  `{frameId, ptsMs, sha256}` de cada transferência. A saída nunca contém chave de venda.

O gate de conciliação entre zonas (`restrictCrossZoneReconciliation`, RPC v2) **não foi afrouxado**:
mesmo um resultado `established` não libera quantidades até existir detector homologado, calibração de
relógio medida, contrato de unidades e aprovação do operador.

## Testes (`test/pdv-object-continuity.test.ts`, 16 casos, geometria v5 real, observações sintéticas)

Travessia contínua homologada (estabelecida, cadeia de PTS/hash); mesma travessia sem homologação
(candidata); item independente em cada zona (nunca vinculado); duas garrafas semelhantes juntas;
trajetórias cruzadas no mesmo instante; troca de identidade; oclusão curta aceita, longa e com competidor
rejeitadas; quadro perdido e salto de PTS; sacola/grupo (unidades desconhecidas); passagem sob máscara de
exclusão; vendas simultâneas em sentidos opostos em instantes distintos (2 unidades); forma do caso real
(repouso à esquerda e retorno ensacado à direita sem track contínuo); retirada final sem nova transferência;
oscilação na borda sem transferência; linhas do tempo inválidas; digest determinístico.

## Benchmark offline no caso real (local, privado)

Execução local neste ambiente isolado, sem rede para provedores, sem modelo pago, sem salvar quadros.
Produtor: `scripts/pdv/offline-continuity-benchmark.py` (OpenCV MOG2 + tracker de centróides, **não
homologado**, sem classificação). Avaliação: `scripts/pdv/evaluate-object-continuity.ts`.
Integridade verificada antes do uso:

| Clipe | SHA-256 | Quadros | Lacunas PTS | Candidatos | Rejeitados por critério geométrico | Passam só na geometria |
|---|---|---:|---:|---:|---:|---:|
| `9623d86a…` (~21:54:22) | `cfacf68e…23e07b` | 1.500 @12 fps | 0 | 18 | 17 | 1 |
| `dd03edd4…` (~21:56:24) | `bd3eb88a…60cb90` | 1.008 @12 fps | 0 | 10 | 9 | 1 |

Motivos (clipe 1): `similar_object_nearby` 9, `ambiguous_occlusion` 7, `low_visibility` 7,
`implausible_motion` 2, `occlusion_too_long` 1; clipe 2: `ambiguous_occlusion` 4, `low_visibility` 4,
`implausible_motion` 3, `similar_object_nearby` 1. Todos: `detector_not_homologated`, `grouped_or_bagged`.
Digests canônicos da evidência de entrada (sem pixels): `32dd19dcd091b30b…` (clipe 1) e `b495fd8038720432…` (clipe 2).

As rajadas de candidatos (≈21:55:14–21:55:40 e ≈21:56:28–21:56:41, relógio **não calibrado**) coincidem
com a linha do tempo humana (garrafas à direita, repouso à esquerda, sacola à direita) e a atividade cessa
≈21:57:16 (humano: ≈21:57:20). Isso valida apenas o alinhamento aproximado da ROI v5, não identidade.
Os dois candidatos que passam na geometria são blobs de 83–167 ms não classificados (mão, produto ou
sacola são indistinguíveis por subtração de fundo).

## Por que o caso real permanece inconclusivo (justificativa técnica)

1. **Oclusão manual e agrupamento:** as garrafas são manipuladas em grupo, cobertas por mãos e ensacadas;
   unidades individuais não ficam continuamente visíveis entre as zonas.
2. **Contrato de captura incompatível com prova contínua:** a sessão temporal autorizada tem no máximo
   64 quadros. Com lacuna máxima de 250 ms, isso cobre ≈ 16 s; o caso real dura ≈ 80 s
   (21:55:16 → 21:56:38) e exigiria ≈ 1.000 quadros contínuos (12 fps). Prova de continuidade exige
   rastreamento contínuo **no dispositivo** (enviando só trilhas, PTS e hashes de quadros de referência)
   ou outro orçamento de quadros — mudança do Agent, a homologar separadamente.
3. **Sem detector/tracker homologado** e **sem calibração de relógio medida**.

## O que falta para `established` (fora desta entrega)

Detector/tracker de objetos homologado executando localmente sobre o decoder compartilhado; contrato de
trilhas versionado (assinado/digest) aceito pelo backend; calibração de relógio medida; teste de aceitação
com vendas controladas LIFE/IDEAL (incluindo transferência temporária conhecida) e auditoria humana de
SKU/unidades; aprovação do operador. Até lá, gates comerciais permanecem OFF.
