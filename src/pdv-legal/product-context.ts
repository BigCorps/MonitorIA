import {z} from "zod";
import type {LocalFiscalDetails} from "../pdv/local-fiscal-details";

/** Broad physical types, not brands, barcodes, identities or fiscal quantities.
 * Keep the vocabulary shared and closed: no unrestricted text from the model. */
export const productKindSchema=z.enum(["mug","cup","basin","plate","bottle","can","cutlery","clothing","toy","food_cover","toothbrush_holder","condiment_holder","basket","pot","home_textile","paper_roll_sheet","notebook","writing_supply","brush","ball","hanger","battery","cleaning_tool","organizer","small_furniture","razor","gift_bag"]);
export type ProductKind=z.infer<typeof productKindSchema>;
export const productKindLabels:Record<ProductKind,string>={mug:"caneca",cup:"copo",basin:"bacia",plate:"prato",bottle:"garrafa",can:"lata",cutlery:"talher",clothing:"vestuário",toy:"brinquedo",food_cover:"protetor de alimentos",toothbrush_holder:"porta-escova",condiment_holder:"porta-condimentos",basket:"cesto",pot:"pote",home_textile:"tecido doméstico",paper_roll_sheet:"papel em rolo ou folha",notebook:"caderno",writing_supply:"material de escrita",brush:"escova",ball:"bola",hanger:"cabide",battery:"pilha",cleaning_tool:"utensílio de limpeza",organizer:"organizador",small_furniture:"móvel pequeno",razor:"aparelho de barbear",gift_bag:"sacola de presente"};
export const storedProductHintSchema=z.object({trackId:z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),kind:productKindSchema,evidenceIds:z.array(z.string().uuid()).length(2),confidence:z.number().min(.85).max(1)}).strict();
export type StoredProductHint=z.infer<typeof storedProductHintSchema>;
const rules:readonly [ProductKind,RegExp][]=[
 ["home_textile",/^(MANTAS?|COLCHAS?|FRONHAS?|FLANELAS?|PANO DE PRATO|TAPETE DE BANHEIRO|TOALHAS? (DE )?(BANHO|ROSTO))\b/],
 ["paper_roll_sheet",/^PAPEL (DE )?(PRESENTE|PAREDE)\b/],
 ["notebook",/^CADERNOS?\b/],
 ["writing_supply",/^(CANETINHAS?|CANETAS? (ESFEROGRAFICAS?|GEL|HIDROGRAFICAS?)|LAPIS DE COR)\b/],
 ["brush",/^ESCOVA(S)? (DE DENTE|SANITARIA|DE CABELO)\b/],
 ["ball",/^BOLA (DE )?(FUTEBOL|VOLEI|BASQUETE|TENIS)\b/],
 ["hanger",/^CABIDES?\b/],
 ["battery",/^PILHAS?\b/],
 ["cleaning_tool",/^(RODOS?|RODINHOS?|VASSOURAS?|PA PLASTICA)\b/],
 ["organizer",/^ORGANIZADOR(ES)?\b/],
 ["small_furniture",/^(CADEIRINHAS?|BANQUINHOS?|MESINHAS?)\b/],
 ["razor",/^(APARELHO DE BARBEAR|PRESTOBARBA)\b/],
 ["gift_bag",/^SACOLA DE PRESENTE\b/],
 ["food_cover",/^(PROTETOR|TELA|COBRE) (DE )?ALIMENTOS?\b/],
 ["toothbrush_holder",/^PORTA ESCOVAS?\b/],
 ["condiment_holder",/^PORTA (CONDIMENTOS?|TEMPEROS?)\b/],
 ["mug",/^(CANECA|CANECAS)\b/],["cup",/^(COPO|COPOS)\b/],
 ["basin",/^(BACIA|BACIAS)\b/],["plate",/^(PRATO|PRATOS)\b/],
 ["bottle",/^(GARRAFA|GARRAFAS|SQUEEZE)\b/],["can",/^(LATA|LATAS)\b/],
 ["cutlery",/^(TALHER|TALHERES|GARFO|GARFOS|COLHER|COLHERES)\b/],
 ["clothing",/^(COLETE|COLETES|CAMISETA|CAMISETAS|BLUSA|BLUSAS|CALCA|CALCAS|BERMUDA|BERMUDAS)\b/],
 ["toy",/^(BRINQUEDO|BRINQUEDOS|BONECA|BONECAS|BONECO|BONECOS)\b/],
 ["basket",/^(CESTO|CESTOS|CESTA|CESTAS)\b/],["pot",/^(POTE|POTES)\b/],
];
export function fiscalProductKind(name:string):ProductKind|null{
 const normalized=name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/[^A-Z0-9]+/g," ").trim();
 // Accessories, sets and ambiguous descriptions are intentionally not guessed.
 if(/^(KIT|JOGO|CONJUNTO|TAMPA|REFIL|SUPORTE|CAPA)\b/.test(normalized))return null;
 return rules.find(([,rule])=>rule.test(normalized))?.[0]??null;
}
export type ProductContext=Readonly<{kind:ProductKind;label:string;candidates:readonly string[]}>;
/** Compare independent visual types with authorized fiscal names at display time.
 * There is no one-to-one matching, quantity calculation, or identity decision.
 * Even a unique candidate remains only a possibility. No model call. */
export function contextualProductCandidates(items:LocalFiscalDetails["items"],hints:readonly StoredProductHint[]):ProductContext[]{
 if(!items?.length||!hints.length)return [];
 const byKind=new Map<ProductKind,Set<string>>();
 for(const item of items){
  if(Number(item.cancelledQuantity)>0||Number(item.quantity)<=0)continue;
  const kind=fiscalProductKind(item.name);if(!kind)continue;
  const names=byKind.get(kind)??new Set<string>();names.add(item.name);byKind.set(kind,names);
 }
 return [...new Set(hints.map(h=>h.kind))].map(kind=>({kind,label:productKindLabels[kind],candidates:[...(byKind.get(kind)??[])].slice(0,8)}));
}
