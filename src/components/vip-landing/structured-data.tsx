import { vipConfig } from "@/src/vip/config";
import { vipCommercialCopyEnabled, vipCommercialLandingCopy } from "@/src/lib/vip-landing-content";

export function VipStructuredData() {
  const copy = vipCommercialLandingCopy(vipCommercialCopyEnabled());
  const data = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        "@id": `${vipConfig.url}/#website`,
        url: vipConfig.url,
        name: vipConfig.productName,
        alternateName: "MonitorIA.cam VIP",
        description:
          copy.websiteDescription,
        inLanguage: "pt-BR",
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${vipConfig.url}/#software`,
        name: vipConfig.productName,
        url: vipConfig.url,
        applicationCategory: "BusinessApplication",
        applicationSubCategory: "VideoAnalyticsApplication",
        operatingSystem: "Web, Windows 10, Windows 11, Linux",
        inLanguage: "pt-BR",
        provider: {
          "@type": "Organization",
          name: "BigCorps",
          url: "https://bigcorps.com.br",
        },
        description:
          "Monitoramento com IA para operações em escala, com Pesquisa IA, inteligência entre câmeras, saúde operacional, projetos multiambiente e implantação assistida.",
        areaServed: {
          "@type": "Country",
          name: "Brasil",
        },
      },
      {
        "@type": "FAQPage",
        "@id": `${vipConfig.url}/#faq`,
        inLanguage: "pt-BR",
        mainEntity: copy.faq.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.a,
          },
        })),
      },
    ],
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{
        __html: JSON.stringify(data).replace(/</g, "\\u003c"),
      }}
    />
  );
}
