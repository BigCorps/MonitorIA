export const MAX_CSV_BYTES = 750_000;
export const MAX_SALES_ROWS = 10_001, MAX_SALES_COLS = 100;
const MAX_ROWS = MAX_SALES_ROWS, MAX_COLS = MAX_SALES_COLS;
const fields = [
 ["saleId","Identificador da venda",true,["id venda","venda id","id da venda","codigo venda","numero venda","numero cupom","cupom","sale id","transaction id","id transacao","id pedido","numero pedido"]],
 ["date","Data da venda",false,["data","data venda","data da venda","sale date","data transacao"]],
 ["receivedAt","Conclusão da venda",true,["data hora","data e hora","data hora venda","data e hora da venda","data hora transacao","data pagamento","data recebimento","dt recebimento","dtrecebimento","dt movimento","data hora pagamento","data conclusao","data finalizacao","horario venda","hora venda","hora da venda","hora","horario","sale time","paid at","completed at","timestamp"]],
 ["openedAt","Início da venda",false,["inicio","hora inicio","horario inicio","data abertura","dt abertura","dtabertura","data e hora abertura","data hora inicio","opened at","started at"]],
 ["quantity","Quantidade de produtos",true,["quantidade","qtd","qtde","quantidade itens","total itens","quantidade total","quantidade produtos","quantity","units","item quantity","qtd itens"]],
 ["status","Situação da venda",true,["status","situacao","status venda","situacao venda","status pagamento","situacao pagamento","payment status","sale status"]],
 ["branch","Loja / unidade",false,["loja","unidade","filial","codigo loja","id loja","codigo filial","store","store id","branch","branch id"]],
 ["terminal","Terminal / caixa",false,["terminal","id terminal","codigo terminal","caixa","pdv","numero caixa","checkout","terminal id","register id"]],
 ["product","Nome do produto",false,["produto","nome produto","descricao produto","nome do produto","descricao do produto","product","product name","item name"]],
 ["sku","Código do produto",false,["sku","ean","codigo barras","codigo de barras","codigo produto","id produto","product id","product code"]],
 ["unit","Unidade de medida",false,["unidade medida","unidade de medida","um","unit","unit of measure"]],
 ["itemId","Identificador do item",false,["id item","id linha","numero item","line id","item id"]],
 ["total","Valor total",false,["valor total","total venda","valor venda","total","valor pago","total pago","sale total","total amount"]],
 ["unitPrice","Valor unitário",false,["valor unitario","preco unitario","unit price"]],
 ["itemTotal","Valor do item",false,["valor item","total item","item total","line total"]],
 ["payment","Meio de pagamento",false,["forma pagamento","forma de pagamento","meio pagamento","meio de pagamento","tipo pagamento","payment method"]],
 ["paymentAmount","Valor por pagamento",false,["valor pagamento","valor do pagamento","payment amount"]],
 ["cancelledAt","Horário do cancelamento",false,["data cancelamento","dt cancelamento","dtcancelamento","hora cancelamento","cancelled at"]],
 ["cancelledQty","Quantidade cancelada",false,["quantidade cancelada","qtd cancelada","cancelled quantity"]],
 ["cancelled","Cancelamento",false,["cancelado","cancelamento","cancelamento total","cancelled","canceled"]],
 ["partialCancelled","Cancelamento parcial",false,["cancelamento parcial","parcialmente cancelado","partial cancellation"]],
 ["reversed","Estorno",false,["estorno","estornado","reversed","refund","status estorno"]],
 ["discount","Desconto",false,["desconto","valor desconto","discount"]],
 ["change","Troco",false,["troco","valor troco","change"]],
] as const;
export type CsvField = {key:string;label:string;required:boolean;state:"found"|"missing"|"ambiguous"|"review";columns:string[];nonEmpty:number};
export type CsvDiagnostic = {delimiter:string;encoding:string;headerRow:number;rows:number;columns:number;fields:CsvField[];warnings:string[];unmapped:string[];blocking:string[]};
const norm=(s:string)=>s.replace(/([a-z0-9])([A-Z])/g,"$1 $2").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();
export function parseSalesCsvRows(text:string,delimiter:string):string[][] {
 const rows:string[][]=[];let row:string[]=[],cell="",quoted=false,closed=false;
 const push=()=>{if(row.length>=MAX_COLS)throw Error("O arquivo excede 100 colunas.");row.push(cell.trim());cell="";closed=false;};
 const end=()=>{push();if(row.some(Boolean)){if(rows.length>=MAX_ROWS)throw Error("O arquivo excede 10 mil linhas de dados.");rows.push(row);}row=[];};
 for(let i=0;i<text.length;i++){const ch=text[i];
  if(quoted){if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=ch;continue;}
  if(ch===delimiter){push();continue;}
  if(ch==="\r"||ch==="\n"){if(ch==="\r"&&text[i+1]==="\n")i++;end();continue;}
  if(closed){if(ch===" "||ch==="\t")continue;throw Error("Aspas inválidas no CSV.");}
  if(ch==='"'){if(cell.trim())throw Error("Aspas inválidas no CSV.");cell="";quoted=true;}else cell+=ch;
 }
 if(quoted)throw Error("O arquivo contém aspas sem fechamento.");
 if(cell||row.length||closed)end();
 return rows;
}
const aliases=fields.map(f=>new Set<string>(f[3]));
export function diagnoseSalesCsv(bytes:Uint8Array):CsvDiagnostic{
 if(!bytes.length||bytes.length>MAX_CSV_BYTES)throw Error("Selecione um CSV de até 750 KB.");
 let text:string,encoding="UTF-8";
 try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{text=new TextDecoder("windows-1252").decode(bytes);encoding="Windows-1252";}
 text=text.replace(/^\uFEFF/,"");
 if(text.includes("\u0000")||!text.trim())throw Error("Arquivo inválido ou vazio. Exporte novamente em CSV.");
 return diagnoseSalesTables([";",",","\t","|"].flatMap(delimiter=>{
  try{return [{delimiter,rows:parseSalesCsvRows(text,delimiter)}];}catch{return [];}
 }),encoding);
}
export function diagnoseSalesTables(tables:{delimiter:string;rows:string[][]}[],encoding:string):CsvDiagnostic{
 const candidates:{delimiter:string;rows:string[][];index:number;score:number}[]=[];
 for(const {delimiter,rows} of tables){
  for(let index=0;index<Math.min(10,rows.length-1);index++){
   const h=rows[index];if(h.length<2||h.some(v=>!v||v.length>120))continue;
   const normalized=h.map(norm);
   const hits=aliases.filter(a=>normalized.some(n=>a.has(n))).length+(h.includes("Data / Hora (GMT -3)")?1:0);
   const sample=rows.slice(index+1,index+21);const consistent=sample.filter(r=>r.length===h.length).length;
   if(consistent===0)continue;
   candidates.push({delimiter,rows,index,score:hits*100+consistent-Math.min(index,9)});
  }
 }
 candidates.sort((a,b)=>b.score-a.score);
 const best=candidates[0];if(!best||best.score<100)throw Error("Não foi possível identificar o cabeçalho de vendas. Exporte um relatório com nomes de colunas.");
 if(candidates[1]?.score===best.score)throw Error("Estrutura ambígua. Exporte um arquivo com apenas uma tabela de vendas.");
 const header=best.rows[best.index],data=best.rows.slice(best.index+1),normalized=header.map(norm);
 if(!data.length||data.some(r=>r.length!==header.length))throw Error("O arquivo contém linhas com número de colunas diferente do cabeçalho. Verifique totais, rodapés e tabelas adicionais.");
 // Onii transaction export: "Modalidade" is the payment method only
 // with the corroborating transaction-export headers. Do not infer it in
 // unrelated ERP layouts or treat transaction time as paidAt.
 const oniiTransactionReport=header.includes("Data / Hora (GMT -3)")&&["id transacao","status","loja","total carrinho","total pago","modalidade","formato transacao"].every(h=>normalized.includes(h));
 const used=new Set<number>();
 const detected:CsvField[]=fields.map((f,i)=>{
  const indexes=normalized.flatMap((n,j)=>(aliases[i].has(n)||(f[0]==="receivedAt"&&header[j]==="Data / Hora (GMT -3)")||(oniiTransactionReport&&f[0]==="payment"&&n==="modalidade")||(oniiTransactionReport&&f[0]==="product"&&n==="item")||(oniiTransactionReport&&f[0]==="sku"&&n==="cod de barras")||(oniiTransactionReport&&f[0]==="unitPrice"&&n==="preco un"))?[j]:[]);
  indexes.forEach(j=>used.add(j));
  const values=indexes.length===1?data.map(r=>r[indexes[0]]).filter(Boolean):[];
  let state:CsvField["state"]=indexes.length===0?"missing":indexes.length>1?"ambiguous":values.length!==data.length?"review":"found";
  if(state==="found"&&f[0]==="quantity"&&!values.every(v=>/^\d+(?:[.,]\d+)?$/.test(v)))state="review";
  if(state==="found"&&f[0]==="receivedAt"&&!values.every(v=>/\d{1,2}:\d{2}/.test(v)))state="review";
  if(state==="found"&&f[0]==="date"&&!values.every(v=>/\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/.test(v)))state="review";
  if(f[0]==="receivedAt"&&indexes.some(j=>header[j]==="Data / Hora (GMT -3)")&&state==="found")state="review";
  return {key:f[0],label:f[1],required:f[2],state,columns:indexes.map(j=>header[j]),nonEmpty:values.length};
 });
 const required=detected.filter(f=>f.required&&f.state!=="found").map(f=>f.label);
 const received=detected.find(f=>f.key==="receivedAt")!;
 const date=detected.find(f=>f.key==="date")!;
 const timeIndex=header.indexOf(received.columns[0]??"");
 if(received.state==="found"&&timeIndex>=0&&!data.every(r=>/\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/.test(r[timeIndex]))&&date.state!=="found")required.push("Data da venda");
 const warnings=["A identificação é preliminar: confirme significado, fuso horário, situação de pagamento, cancelamentos e granularidade das linhas antes de integrar.","Loja e terminal são obrigatórios quando houver múltiplos locais ou caixas; em operação única, o vínculo deve ser confirmado."];
 if(oniiTransactionReport){
  warnings.push("Relatório de transações Onii: Data / Hora (GMT -3) informa o horário da transação, ainda não homologado como horário de conclusão. Total Pago pode estar preenchido em transações canceladas ou recusadas; não confirma pagamento sem validar o Status.");
  warnings.push("Confirme os itens por transação e os horários de registro e cancelamento. Não use o valor do carrinho ou o número de linhas como quantidade de produtos.");
 }
 if(best.index)warnings.push("Foram ignoradas linhas iniciais antes do cabeçalho.");
 if(new Set(normalized).size!==normalized.length){warnings.push("Existem cabeçalhos repetidos. Revise o mapeamento.");required.push("Cabeçalhos únicos");}
 const sale=detected.find(f=>f.key==="saleId")!;
 if(sale.state==="found"){const i=header.indexOf(sale.columns[0]);if(new Set(data.map(r=>r[i])).size<data.length)warnings.push("Identificadores de venda repetidos: o arquivo pode conter uma linha por produto ou pagamento. Não some valores nem conte linhas como vendas.");}
 return {delimiter:best.delimiter,encoding,headerRow:best.index+1,rows:data.length,columns:header.length,fields:detected,warnings,unmapped:header.filter((_,i)=>!used.has(i)),blocking:required};
}

