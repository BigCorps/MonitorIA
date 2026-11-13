import assert from "node:assert/strict";
import { test } from "node:test";
import { articleSlugPattern, normalizePublicArticle } from "../src/lib/marketing/article-schema";

const row = {
  slug: "cameras-com-inteligencia-artificial",
  title: "Como aproveitar câmeras existentes com inteligência artificial",
  excerpt: "Entenda o uso de IA sobre imagens captadas por câmeras existentes, os cuidados técnicos e seus limites.",
  category: "Tecnologia",
  meta_title: "IA para câmeras existentes | MonitorIA",
  meta_description: "Guia prático para entender como funciona a IA em câmeras de segurança.",
  published_at: "2026-11-13T12:00:00Z",
  updated_at: "2026-11-13T12:00:00Z",
  sections: [{ heading: "Introdução", paragraphs: ["A tecnologia organiza registros, mas não substitui o DVR."], bullets: [] }],
};

test("artigo publicado com conteúdo estruturado é normalizado", () => {
  const result = normalizePublicArticle(row);
  assert.equal(result?.slug, row.slug);
  assert.equal(result?.sections[0].paragraphs.length, 1);
});
test("slugs perigosos e dados incompletos não são publicados", () => {
  assert.equal(articleSlugPattern.test("../dashboard"), false);
  assert.equal(articleSlugPattern.test("texto?x=1"), false);
  assert.equal(normalizePublicArticle({ ...row, slug: "../dashboard" }), null);
  assert.equal(normalizePublicArticle({ ...row, sections: [{ heading: "X", paragraphs: [] }] }), null);
  assert.equal(normalizePublicArticle({ ...row, published_at: "invalid" }), null);
});
test("conteúdo HTML não é tratado como marcação e permanece texto literal", () => {
  const result = normalizePublicArticle({ ...row, sections: [{ heading: "Aviso", paragraphs: ["<img src=x onerror=alert(1)>"] }] });
  assert.equal(result?.sections[0].paragraphs[0], "<img src=x onerror=alert(1)>");
});
