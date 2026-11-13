import { getPublishedArticles } from "@/src/lib/marketing/public-articles";
import { appConfig } from "@/src/lib/app-config";

export const revalidate = 3600;
function escapeXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
export async function GET() {
  const articles = (await getPublishedArticles()).slice(0, 20);
  const items = articles.map((a) => {
    const url = appConfig.url + "/artigos/" + a.slug;
    return "<item><title>" + escapeXml(a.title) + "</title><link>" + url +
      "</link><guid isPermaLink=\"true\">" + url + "</guid><description>" +
      escapeXml(a.excerpt) + "</description><pubDate>" +
      new Date(a.publishedAt).toUTCString() + "</pubDate></item>";
  }).join("");
  const xml = '<?xml version="1.0" encoding="UTF-8"?>' +
    '<rss version="2.0"><channel><title>MonitorIA — Artigos</title><link>' +
    appConfig.url + '/artigos</link><description>Guias sobre câmeras e inteligência artificial</description><language>pt-br</language>' +
    items + '</channel></rss>';
  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=600" },
  });
}
