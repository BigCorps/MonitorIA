import type {PurchaseLine} from "./purchase-xml";
export type CatalogProduct={code:string;name:string;ean:string;unit:string};
const gtin=(s:string)=>/^(?:\d{8}|\d{12,14})$/.test(s)&&!/^0+$/.test(s)?s.padStart(14,"0"):null;
export function exactPurchaseMatches(line:PurchaseLine,products:CatalogProduct[]){
 const keys=new Set([gtin(line.ean),gtin(line.taxEan)].filter((v):v is string=>v!==null));
 return products.filter(p=>{const k=gtin(p.ean);return k!==null&&keys.has(k);});
}
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/(\d)\s*(ML|KG|MG|G|L)\b/g,"$1$2").replace(/[^A-Z0-9]+/g," ").trim();
const stop=new Set(["DE","DA","DO","COM","SEM","UN","CX","CR","DZ","FD","PCT"]);
function tokens(s:string){return [...new Set(norm(s).split(" ").filter(x=>x.length>1&&!stop.has(x)))];}
const sizes=(s:string):string[]=>norm(s).match(/\b\d+(?:ML|KG|MG|G|L)\b/g)??[];
export function namePurchaseSuggestions(line:PurchaseLine,products:CatalogProduct[],limit=5){
 const query=tokens(line.description),qSizes=sizes(line.description);
 if(query.length<2)return [];
 const q=new Set(query);
 return products.map(product=>{
   const p=tokens(product.name),pSizes=sizes(product.name);
   if(qSizes.length&&pSizes.length&&!qSizes.some(s=>pSizes.includes(s)))return {product,score:0};
   const overlap=p.filter(t=>q.has(t)).length;
   const score=overlap<2?0:2*overlap/(p.length+query.length);
   return {product,score};
 }).filter(x=>x.score>=0.45).sort((a,b)=>b.score-a.score||a.product.code.localeCompare(b.product.code)).slice(0,limit).map(x=>x.product);
}
