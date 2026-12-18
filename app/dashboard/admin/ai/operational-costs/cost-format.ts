export const money=(amount:number|null)=>amount===null?"—":new Intl.NumberFormat("pt-BR",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:4}).format(amount);
export const number=(amount:number|null)=>amount===null?"—":new Intl.NumberFormat("pt-BR",{maximumFractionDigits:3}).format(amount);
export const timestamp=(value:string|null)=>value?new Intl.DateTimeFormat("pt-BR",{dateStyle:"short",timeStyle:"short",timeZone:"America/Sao_Paulo"}).format(new Date(value)):"—";
