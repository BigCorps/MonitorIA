import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ContentSection, MarketingPage, Prose } from "@/src/components/marketing/content-page";
import { getPublishedArticle } from "@/src/lib/marketing/public-articles";
import { createPageMetadata } from "@/src/lib/seo";
import { appConfig } from "@/src/lib/app-config";

export const revalidate = 3600;

type Props = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const article = await getPublishedArticle(slug);
  if (!article) return { robots: { index: false, follow: false } };
  const base = createPageMetadata({
    title: article.metaTitle,
    description: article.metaDescription,
    path: "/artigos/" + slug as `/${string}`,
  });
  return {
    ...base,
    openGraph: {
      ...base.openGraph,
      type: "article",
      publishedTime: article.publishedAt,
      modifiedTime: article.updatedAt,
    },
  };
}
export default async function ArticlePage({ params }: Props) {
  const { slug } = await params;
  const article = await getPublishedArticle(slug);
  if (!article) notFound();

  const canonical = appConfig.url + "/artigos/" + article.slug;
  const schema = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: article.title,
    description: article.metaDescription,
    url: canonical,
    mainEntityOfPage: canonical,
    inLanguage: "pt-BR",
    datePublished: article.publishedAt,
    dateModified: article.updatedAt,
    author: { "@type": "Organization", name: appConfig.company, url: "https://bigcorps.com.br" },
    publisher: { "@type": "Organization", name: appConfig.company, url: "https://bigcorps.com.br" },
  };
  return (
    <MarketingPage eyebrow={article.category} title={article.title} lead={article.excerpt}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }}
      />
      <ContentSection label="Guia" title="Entenda o assunto">
        <Prose>
          <p>
            Publicado em <time dateTime={article.publishedAt}>{new Date(article.publishedAt).toLocaleDateString("pt-BR")}</time>
            {" · "}Atualizado em <time dateTime={article.updatedAt}>{new Date(article.updatedAt).toLocaleDateString("pt-BR")}</time>
          </p>
          {article.sections.map((section, i) => (
            <section key={i}>
              <h2>{section.heading}</h2>
              {section.paragraphs.map((paragraph, j) => <p key={j}>{paragraph}</p>)}
              {section.bullets.length ? (
                <ul>{section.bullets.map((bullet, j) => <li key={j}>{bullet}</li>)}</ul>
              ) : null}
            </section>
          ))}
          <p>As análises por IA são auxiliares e podem apresentar erros. Para decisões importantes, confira sempre as evidências originais.</p>
          <p><Link href="/artigos">Ver todos os artigos</Link></p>
        </Prose>
      </ContentSection>
    </MarketingPage>
  );
}
