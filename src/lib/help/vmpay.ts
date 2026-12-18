import { appConfig } from "@/src/lib/app-config";

export const vmpayPurpose =
  "Integrar o sistema de vendas VMpay à MonitorIA para conciliação automática de vendas com imagens das câmeras, análise de produtos registrados, identificação de divergências operacionais e prevenção de perdas.";

export const vmpaySupport = {
  accessRequestForm: "https://app.pipefy.com/public/form/HCEEqWwm",
  helpCenter: "https://vmtecnologiasupport.zendesk.com/hc/pt-br",
  apiKeyGuide: "https://vmtecnologiasupport.zendesk.com/hc/pt-br/articles/53645801387931-Como-gerar-uma-Chave-de-API-no-VMpay",
};

export const vmpaySupportMessage =
  "Olá! Preciso de apoio com a liberação da API do VMpay para a MonitorIA.";

export const bigCorpsPublicFields = [
  { label: "CNPJ", value: appConfig.legal.taxId },
  { label: "Razão social no Contrato Social", value: "BIGCORPS TECNOLOGIA LTDA" },
  { label: "Endereço empresarial", value: appConfig.legal.address },
];

export const vmpayDocumentSupportPath = "/dashboard/support#documentos-vmpay";
export const vmpayDocumentBasePath = "/dashboard/support/documentos-vmpay";

export const vmpayDocuments = [
  {
    id: "cartao-cnpj",
    title: "Cartão CNPJ da BigCorps",
    filename: "cartao-cnpj-bigcorps.pdf",
    bytes: 102983,
    sha256: "baf41270e8a51f333b22ff3003dbf5523d2e0ab2b5ce0bd0e3e8ed4c223f42e1",
  },
  {
    id: "contrato-social",
    title: "Contrato Social da BigCorps",
    filename: "contrato-social-bigcorps.pdf",
    bytes: 592752,
    sha256: "cbf6f52dfb4bc2fe34e7ef13ee589e89fbf83207a5cd2e4a8110c1c993817eb3",
  },
] as const;
