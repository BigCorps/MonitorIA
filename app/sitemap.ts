import type { MetadataRoute } from "next";
import { helpTutorials } from "@/src/lib/help/tutorials";
import { appConfig } from "@/src/lib/app-config";
import { getPublishedArticles } from "@/src/lib/marketing/public-articles";

export const revalidate = 300;

const pages: Array<{
  path: string;
  changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"];
  priority: number;
}> = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
  { path: "/como-funciona", changeFrequency: "monthly", priority: 0.9 },
  { path: "/recursos", changeFrequency: "monthly", priority: 0.85 },
  { path: "/ia-para-cameras", changeFrequency: "monthly", priority: 0.9 },
  { path: "/cameras-de-seguranca-com-ia", changeFrequency: "monthly", priority: 0.9 },
  { path: "/para-comercios", changeFrequency: "monthly", priority: 0.85 },
  { path: "/seguranca-e-privacidade", changeFrequency: "monthly", priority: 0.8 },
  { path: "/faq", changeFrequency: "monthly", priority: 0.8 },
  { path: "/ajuda", changeFrequency: "monthly", priority: 0.75 },
  { path: "/status", changeFrequency: "daily", priority: 0.5 },
  { path: "/sobre", changeFrequency: "yearly", priority: 0.6 },
  { path: "/contato", changeFrequency: "yearly", priority: 0.6 },
  { path: "/privacidade", changeFrequency: "yearly", priority: 0.4 },
  { path: "/retencao", changeFrequency: "yearly", priority: 0.4 },
  { path: "/subprocessadores", changeFrequency: "monthly", priority: 0.4 },
  { path: "/dpa", changeFrequency: "yearly", priority: 0.3 },
  { path: "/resposta-a-incidentes", changeFrequency: "yearly", priority: 0.3 },
  { path: "/aviso-de-monitoramento", changeFrequency: "yearly", priority: 0.3 },
  { path: "/termos", changeFrequency: "yearly", priority: 0.4 },
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const articles = await getPublishedArticles();
  const institutional: MetadataRoute.Sitemap = pages.map((page) => ({
    url: new URL(page.path, appConfig.url).toString(),
    changeFrequency: page.changeFrequency,
    priority: page.priority,
  }));
  institutional.push(...helpTutorials.map(({ path, updatedAt }) => ({
    url: new URL(path, appConfig.url).toString(),
    lastModified: new Date(updatedAt),
    changeFrequency: "monthly" as const,
    priority: 0.7,
  })));
  if (articles.length === 0) return institutional;
  return [
    ...institutional,
    { url: appConfig.url + "/artigos", changeFrequency: "weekly", priority: 0.8 },
    ...articles.map((article) => ({
      url: appConfig.url + "/artigos/" + article.slug,
      lastModified: new Date(article.updatedAt),
      changeFrequency: "monthly" as const,
      priority: 0.75,
    })),
  ];
}
