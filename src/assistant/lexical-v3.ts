/** Small deterministic synonym dictionary; no paid query rewrite. */
export function expandLexicalQueryV3(query: string) {
  if (/\b(n[aã]o|sem|exceto|nenhum[a]?|ningu[eé]m|nunca|nem)\b|["-]|\bOR\b/i.test(query)) return query;
  const groups = [
    [/^(entrega|encomenda|remessa|pacote)$/i, 'entrega OR encomenda OR remessa OR pacote'],
    [/^(cachorro|cao|cão|canino)$/i, 'cachorro OR cão OR canino'],
    [/^(violao|violão|instrumento musical)$/i, 'violão OR "instrumento musical"'],
    [/^(papeis|papéis|documentos)$/i, 'papéis OR documentos'],
    [/^(capacete|helmet)$/i, 'capacete OR helmet'],
  ] as const;
  return groups.find(([pattern]) => pattern.test(query.trim()))?.[1] ?? query;
}
