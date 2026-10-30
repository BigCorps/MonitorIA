import { vipConfig } from "@/src/vip/config";
// A única página VIP indexável é a landing comercial pública.
export const dynamic = "force-static";
export function GET() {
 const xml = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
  '<url><loc>' + vipConfig.url + '/</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>' +
  '</urlset>';
 return new Response(xml,{headers:{"Content-Type":"application/xml; charset=utf-8"}});
}
