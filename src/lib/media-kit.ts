export const mediaCategories = [
  { id: "KitCompleto", title: "Kit completo", description: "Todos os avisos reunidos em uma cartela." },
  { id: "Monitoramento", title: "Monitoramento", description: "Informe que o ambiente é monitorado pela MonitorIA." },
  { id: "PrevencaoFurtos", title: "Prevenção de furtos", description: "Sinalização para áreas de circulação e saída." },
  { id: "Vendas", title: "Vendas", description: "Sinalização para caixas e áreas de atendimento." },
  { id: "Estoque", title: "Estoque", description: "Sinalização para o estoque e áreas de controle." },
] as const;

export const mediaVariants = [
  { size: "A4", theme: "Claro", label: "A4 · Claro" },
  { size: "A4", theme: "Escuro", label: "A4 · Escuro" },
  { size: "A3", theme: "Claro", label: "A3 · Claro" },
  { size: "A3", theme: "Escuro", label: "A3 · Escuro" },
] as const;

export function mediaFilename(category: typeof mediaCategories[number], variant: typeof mediaVariants[number]) {
  return `MonitorIA_${category.id}_${variant.size}_${variant.theme}.pdf`;
}

// Only the published originals are downloadable; never trust a path from the request.
export const mediaManifest: Readonly<Record<string, { bytes: number; sha256: string }>> = Object.freeze({
  "MonitorIA_Estoque_A3_Claro.pdf": {
    "bytes": 540354,
    "sha256": "e25ba9bcf931e311604cc94a63a29798d4782e0d88d3f87837b1a73c2555d065"
  },
  "MonitorIA_Estoque_A3_Escuro.pdf": {
    "bytes": 542443,
    "sha256": "fbbc3de8ab947e3c515897055074c639a5f5a1b94e3b89b80fd6f3168141f9d1"
  },
  "MonitorIA_Estoque_A4_Claro.pdf": {
    "bytes": 537229,
    "sha256": "b46279c56d019510612415ca43105f0c397d81c5778487dc8ea65b98dd8ded03"
  },
  "MonitorIA_Estoque_A4_Escuro.pdf": {
    "bytes": 538446,
    "sha256": "6b3373deb7f69140e2fc36857f9b5d35f1a2f9a0bd4f7d17ae66160835dd65d6"
  },
  "MonitorIA_KitCompleto_A3_Claro.pdf": {
    "bytes": 599754,
    "sha256": "fadc35015c5b7f6eec8340a70346a749f2314c6c54b4f57fc8a6e026691e9e55"
  },
  "MonitorIA_KitCompleto_A3_Escuro.pdf": {
    "bytes": 601869,
    "sha256": "104a4238b3fc608b3b8512b2aaff80cc036eedd0f75a80cbf627370989928ae5"
  },
  "MonitorIA_KitCompleto_A4_Claro.pdf": {
    "bytes": 595383,
    "sha256": "f96e7a139339102008cb9f9be0e287d62ec1ffde25c0d4e4d7bbe4c5304558cd"
  },
  "MonitorIA_KitCompleto_A4_Escuro.pdf": {
    "bytes": 596597,
    "sha256": "a3086b327baaab95d76371372984ea9fcf0170b3ad5eb93a7c409c5183b51ee0"
  },
  "MonitorIA_Monitoramento_A3_Claro.pdf": {
    "bytes": 569934,
    "sha256": "54ffe62959c07bc8dd852d7c9aee69ca8146c0fa4aded66e1c64acab2b82e2e7"
  },
  "MonitorIA_Monitoramento_A3_Escuro.pdf": {
    "bytes": 572040,
    "sha256": "d1c8885824e2535f13c905f3f5245b047b76c9a9ac7a8f71a0742471aed2e05f"
  },
  "MonitorIA_Monitoramento_A4_Claro.pdf": {
    "bytes": 566814,
    "sha256": "b71843126fd111cbba52c76dac223cbb1951da5c0c9b35b7630926c04239c3bb"
  },
  "MonitorIA_Monitoramento_A4_Escuro.pdf": {
    "bytes": 568024,
    "sha256": "0a459d892165f48a609d687148c97a740dae0023c92f2deaa58264bdcfdb306d"
  },
  "MonitorIA_PrevencaoFurtos_A3_Claro.pdf": {
    "bytes": 541227,
    "sha256": "a863effa2d3f5520c7388ea195649c9ffa4c7a60004a7d9c40e45bbe9e9c546b"
  },
  "MonitorIA_PrevencaoFurtos_A3_Escuro.pdf": {
    "bytes": 543318,
    "sha256": "d31d747003e5185784fe42f268f1ca739d13f155789bac87d22c76d55f69c888"
  },
  "MonitorIA_PrevencaoFurtos_A4_Claro.pdf": {
    "bytes": 538105,
    "sha256": "8953a1d0fd4efd3998b6f26c9d53d2cdd297025f867fe1c3a1af3f31b93b741a"
  },
  "MonitorIA_PrevencaoFurtos_A4_Escuro.pdf": {
    "bytes": 539320,
    "sha256": "26e26b4d2f80e637d38f1914df9cb40c32afbedb889beaf0fe47e7d65003263e"
  },
  "MonitorIA_Vendas_A3_Claro.pdf": {
    "bytes": 541082,
    "sha256": "b8ee79fe58c4ea38bcd6c872550c089fd0d4d6dab33f86ba2588170461a80b9d"
  },
  "MonitorIA_Vendas_A3_Escuro.pdf": {
    "bytes": 543161,
    "sha256": "7131d482df3c2ca679b03b2278c5181eb204be2e768b18c2dd588f3e3ab052c2"
  },
  "MonitorIA_Vendas_A4_Claro.pdf": {
    "bytes": 537963,
    "sha256": "030071587aea7ea8406b741646163daf3ec0b47b7f409bec8c8857d699d64108"
  },
  "MonitorIA_Vendas_A4_Escuro.pdf": {
    "bytes": 539166,
    "sha256": "5ecdcb10d9f27cdc5cf1c596a278c0420fa04a436e9fe3f7d3dd8033d58c1dab"
  }
});

export function mediaAsset(filename: string) {
  return Object.hasOwn(mediaManifest, filename) ? mediaManifest[filename] : null;
}
