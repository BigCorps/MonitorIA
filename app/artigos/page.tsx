import type { Metadata } from "next";
import Link from "next/link";
import { ContentSection, MarketingPage, Prose } from "@/src/components/marketing/content-page";
import { getPublishedArticles } from "@/src/lib/marketing/public-articles";
import { createPageMetadata } from "@/src/lib/seo";

export const revalidate = 3600;

export async function generateMetadata(): Promise<Metadata> {
  const articles = await getPublishedArticles();
  return {
    ...createPageMetadata({
      title: "Artigos e guias sobre câmeras com inteligência artificial",
      description: "Guias práticos da MonitorIA sobre câmeras, DVRs, inteligência artificial, pesquisa de acontecimentos e gestão de operações.",
      path: "/artigos",
    }),
    // Evita indexar uma listagem vazia antes da ativação editorial.
    robots: { index: articles.length > 0, follow: true },
  };
}

export default async function ArtigosPage() {
  const articles = await getPublishedArticles();
  return (
    <MarketingPage
      eyebrow="Conhecimento MonitorIA"
      title="Guias para aproveitar melhor as câmeras que você já tem."
      lead="Conteúdo informativo sobre análise de acontecimentos, pesquisa visual e operação de câmeras para negócios."
    >
      <ContentSection label="Biblioteca" title={articles.length ? "Artigos publicados" : "Conteúdo em preparação"}>
        {articles.length ? (
          <div style={{ display: "grid", gap: 20 }}>
            {articles.map((article) => (
              <article key={article.slug} style={{ borderBottom: "1px solid #26394d", paddingBottom: 25 }}>
                <p style={{ color: "#58e2c7", marginBottom: 9 }}>{article.category} · {new Date(article.publishedAt).toLocaleDateString("pt-BR")}</p>
                <h3 style={{ fontSize: 26, marginBottom: 8 }}>
                  <Link href={"/artigos/" + article.slug}>{article.title}</Link>
                </h3>
                <Prose><p>{article.excerpt}</p></Prose>
                <Link href={"/artigos/" + article.slug} style={{ color: "#58e2c7" }}>Ler artigo →</Link>
              </article>
            ))}
          </div>
        ) : (
          <Prose>
            <p>A biblioteca editorial está sendo preparada. Enquanto isso, conheça nossos materiais sobre <Link href="/ia-para-cameras">inteligência artificial para câmeras</Link> e <Link href="/cameras-de-seguranca-com-ia">câmeras de segurança com IA</Link>.</p>
          </Prose>
        )}
      </ContentSection>
    </MarketingPage>
  );
}
