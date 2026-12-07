export type PurchaseLine = {
  position: string; supplierCode: string; description: string; ean: string; taxEan: string;
  unit: string; taxUnit: string; quantity: number; taxQuantity: number;
  gross: number; discount: number; freight: number; insurance: number; other: number;
  ncm: string; cfop: string;
};
export type Purchase = { key: string; supplier: string; supplierTaxId: string; recipientTaxId: string; number: string; lines: PurchaseLine[] };
const NS = "http://www.portalfiscal.inf.br/nfe";
const children = (el: Element, name: string) => Array.from(el.children).filter(x => x.namespaceURI === NS && x.localName === name);
const child = (el: Element, name: string) => children(el,name)[0];
const val = (el: Element, name: string) => child(el,name)?.textContent?.trim() ?? "";
function decimal(el: Element, name: string, optional = false) {
  const raw = val(el,name);
  if (!raw && optional) return 0;
  if (!/^\d{1,15}(\.\d{1,12})?$/.test(raw)) throw new Error("Campo numérico inválido: " + name);
  const n = Number(raw);
  if (!Number.isFinite(n) || n > 1e12) throw new Error("Valor fora do limite: " + name);
  return n;
}
export function parsePurchaseXml(xml: string): Purchase {
  if (xml.length > 2_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("XML excede o limite ou contém declaração proibida.");
  const doc = new DOMParser().parseFromString(xml,"application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("XML inválido.");
  const root = doc.documentElement;
  if (root.namespaceURI !== NS || root.localName !== "nfeProc") throw new Error("Envie o XML completo de uma NF-e processada.");
  const nfe = child(root,"NFe"), protocol = child(root,"protNFe");
  const info = nfe && child(nfe,"infNFe"), prot = protocol && child(protocol,"infProt");
  if (!info || !prot) throw new Error("NF-e ou protocolo ausente.");
  const key = (info.getAttribute("Id") ?? "").replace(/^NFe/,"");
  if (!/^\d{44}$/.test(key) || val(prot,"chNFe") !== key || !["100","150"].includes(val(prot,"cStat"))) throw new Error("Chave ou protocolo de autorização incompatível.");
  const ide = child(info,"ide"), emit = child(info,"emit"), dest = child(info,"dest");
  if (!ide || !emit || !dest || val(ide,"mod") !== "55" || val(ide,"tpAmb") !== "1" || val(ide,"finNFe") !== "1") throw new Error("Apenas NF-e normal de produção.");
  const lines = children(info,"det").map((det,i): PurchaseLine => {
    const prod = child(det,"prod"); if (!prod) throw new Error("Item sem produto.");
    const quantity = decimal(prod,"qCom"), taxQuantity = decimal(prod,"qTrib");
    const gross = decimal(prod,"vProd"), discount = decimal(prod,"vDesc",true);
    if (!(quantity > 0) || !(taxQuantity > 0) || discount > gross) throw new Error("Quantidade ou desconto inválido.");
    return {position: det.getAttribute("nItem") ?? (val(det,"nItem") || String(i+1)),supplierCode:val(prod,"cProd"),description:val(prod,"xProd"),ean:val(prod,"cEAN"),taxEan:val(prod,"cEANTrib"),unit:val(prod,"uCom").toUpperCase(),taxUnit:val(prod,"uTrib").toUpperCase(),quantity,taxQuantity,gross,discount,freight:decimal(prod,"vFrete",true),insurance:decimal(prod,"vSeg",true),other:decimal(prod,"vOutro",true),ncm:val(prod,"NCM"),cfop:val(prod,"CFOP")};
  });
  if (!lines.length || lines.length > 990 || new Set(lines.map(x=>x.position)).size!==lines.length) throw new Error("Itens ausentes, excedentes ou duplicados.");
  const supplierTaxId = val(emit,"CNPJ"), recipientTaxId = val(dest,"CNPJ");
  if (!/^\d{14}$/.test(supplierTaxId) || !/^\d{14}$/.test(recipientTaxId)) throw new Error("CNPJ do emitente ou destinatário ausente.");
  return {key,supplier:val(emit,"xNome"),supplierTaxId,recipientTaxId,number:val(ide,"nNF"),lines};
}
export function suggestedFactor(line: PurchaseLine): number | null {
  if (line.unit === "UN" && line.taxUnit === "UN" && line.quantity === line.taxQuantity) return 1;
  if (line.unit === "DZ") return 12;
  if (["CX","CR","FD","PCT"].includes(line.unit)) {
    if (line.taxUnit === "UN" && line.taxQuantity / line.quantity > 1 && Number.isInteger(line.taxQuantity / line.quantity)) return line.taxQuantity / line.quantity;
    const explicit = line.description.match(/(?:C\/|CX[- ]|CARTELA COM\s+)(\d{1,3})(?:\s*UN\b|\b)/i);
    if (explicit && Number(explicit[1]) > 0) return Number(explicit[1]);
    if (line.taxUnit === "KG") {
      const weights = [...line.description.matchAll(/(?:^|[\s-])(\d+(?:[.,]\d+)?)\s*G\b/gi)];
      const grams = weights.length === 1 ? weights[0] : undefined;
      if (grams) {
        const factor = line.taxQuantity * 1000 / Number(grams[1].replace(",",".")) / line.quantity;
        if (factor > 0 && Math.abs(factor-Math.round(factor)) < 0.00001) return Math.round(factor);
      }
    }
  }
  return null;
}
export function basicCost(line: PurchaseLine, factor: number) {
  if (!Number.isFinite(factor) || factor <= 0 || !Number.isFinite(line.quantity*factor)) return null;
  return (line.gross-line.discount+line.freight+line.insurance+line.other)/(line.quantity*factor);
}
