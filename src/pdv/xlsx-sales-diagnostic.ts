import {inflateRawSync} from "node:zlib";
import {MAX_CSV_BYTES,MAX_SALES_ROWS,MAX_SALES_COLS,diagnoseSalesTables} from "./csv-sales-diagnostic";

const MAX_EXPANDED=8_000_000, MAX_ENTRIES=128;
const invalid=()=>new Error("Excel inválido ou não suportado. Exporte uma única planilha de vendas em XLSX ou CSV, sem fórmulas.");
function entries(input:Uint8Array){
 const b=Buffer.from(input);if(!b.length||b.length>MAX_CSV_BYTES)throw invalid();
 let end=-1;
 for(let i=b.length-22;i>=Math.max(0,b.length-65557);i--)if(b.readUInt32LE(i)===0x06054b50&&i+22+b.readUInt16LE(i+20)===b.length){end=i;break;}
 if(end<0||b.readUInt16LE(end+4)||b.readUInt16LE(end+6))throw invalid();
 const count=b.readUInt16LE(end+10),start=b.readUInt32LE(end+16),size=b.readUInt32LE(end+12);
 if(!count||count>MAX_ENTRIES||count!==b.readUInt16LE(end+8)||start+size!==end)throw invalid();
 const map=new Map<string,Buffer>();let cursor=start,total=0;const ranges:[number,number][]=[];
 for(let i=0;i<count;i++){
  if(cursor+46>end||b.readUInt32LE(cursor)!==0x02014b50)throw invalid();
  const flags=b.readUInt16LE(cursor+8),method=b.readUInt16LE(cursor+10),compressed=b.readUInt32LE(cursor+20),expanded=b.readUInt32LE(cursor+24);
  const len=b.readUInt16LE(cursor+28),extra=b.readUInt16LE(cursor+30),comment=b.readUInt16LE(cursor+32),offset=b.readUInt32LE(cursor+42);
  if(cursor+46+len+extra+comment>end||flags&~0x080e||![0,8].includes(method)||b.readUInt16LE(cursor+34)||offset+30>start||b.readUInt32LE(offset)!==0x04034b50)throw invalid();
  const name=b.subarray(cursor+46,cursor+46+len).toString("utf8");
  if(!/^[A-Za-z0-9_./\[\]-]+$/.test(name)||name.startsWith("/")||name.split("/").includes("..")||map.has(name)||/vbaProject|externalLinks|embeddings|activeX/i.test(name))throw invalid();
  const localLen=b.readUInt16LE(offset+26),localExtra=b.readUInt16LE(offset+28),dataStart=offset+30+localLen+localExtra,dataEnd=dataStart+compressed;
  if(dataEnd>start||b.readUInt16LE(offset+6)!==flags||b.readUInt16LE(offset+8)!==method||b.subarray(offset+30,offset+30+localLen).toString("utf8")!==name||ranges.some(([a,z])=>offset<z&&dataEnd>a))throw invalid();
  ranges.push([offset,dataEnd]);total+=expanded;if(total>MAX_EXPANDED)throw invalid();
  const raw=b.subarray(dataStart,dataEnd),data=method===0?raw:inflateRawSync(raw,{maxOutputLength:Math.max(1,expanded)});
  if(data.length!==expanded)throw invalid();
  // Match central directory checksum; reject corrupted reports.
  if(crc32(data)!==b.readUInt32LE(cursor+16))throw invalid();
  map.set(name,data);cursor+=46+len+extra+comment;
 }
 if(cursor!==end)throw invalid();return map;
}
function crc32(data:Uint8Array){let crc=0xffffffff;for(const byte of data){crc^=byte;for(let j=0;j<8;j++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
type Xml={name:string;attrs:Record<string,string>;children:Xml[];value:string};
function decode(s:string){
 if(/&(?!amp;|lt;|gt;|quot;|apos;|#(?:[0-9]+|x[0-9a-fA-F]+);)/.test(s))throw invalid();
 return s.replace(/&(amp|lt|gt|quot|apos|#(?:[0-9]+|x[0-9a-fA-F]+));/g,(_,e:string)=>{
  if(e==="amp")return "&";if(e==="lt")return "<";if(e==="gt")return ">";if(e==="quot")return '"';if(e==="apos")return "'";
  const n=e[1]==="x"?parseInt(e.slice(2),16):Number(e.slice(1));if(!Number.isInteger(n)||n>0x10ffff||n===0||(n>=0xd800&&n<=0xdfff))throw invalid();return String.fromCodePoint(n);
 });
}
// Intentionally limited OOXML reader: no DTD, entities, processing instructions,
// namespace expansion, CDATA, or unbounded recursion. Unsupported files fail closed.
function xml(data:Buffer|undefined):Xml{
 if(!data)throw invalid();
 const s=new TextDecoder("utf-8",{fatal:true}).decode(data).replace(/^\uFEFF/,"").replace(/^<\?xml\s+[^?]*\?>/,"");
 const root:Xml={name:"",attrs:{},children:[],value:""},stack=[root];let i=0,nodes=0;
 while(i<s.length){
  const end=s.indexOf("<",i),next=end<0?s.length:end;
  if(next>i){stack.at(-1)!.value+=decode(s.slice(i,next));i=next;continue;}
  const token=/^<\/?[A-Za-z_][\w.:-]*(?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?\s*>/.exec(s.slice(i))?.[0];
  if(!token)throw invalid();i+=token.length;
  const name=/^<\/?([\w.:-]+)/.exec(token)![1];
  if(token.startsWith("</")){if(stack.length===1||stack.pop()!.name!==name||!/^<\/[\w.:-]+\s*>$/.test(token))throw invalid();continue;}
  if(++nodes>300000||stack.length>32)throw invalid();
  const attrs:Record<string,string>=Object.create(null);
  for(const m of token.matchAll(/\s+([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)){if(Object.hasOwn(attrs,m[1]))throw invalid();attrs[m[1]]=decode(m[2]??m[3]);}
  const node:Xml={name,attrs,children:[],value:""};stack.at(-1)!.children.push(node);if(!/\/\s*>$/.test(token))stack.push(node);
 }
 if(stack.length!==1||root.children.length!==1||root.value.trim())throw invalid();return root.children[0];
}
const local=(x:Xml)=>x.name.split(":").at(-1);
const children=(x:Xml|undefined,name:string)=>x?.children.filter(c=>local(c)===name)??[];
const child=(x:Xml|undefined,name:string)=>children(x,name)[0];
const rich=(x:Xml)=>children(x,"t").map(v=>v.value).concat(children(x,"r").map(r=>child(r,"t")?.value??"")).join("");
function excelDate(value:string,date1904:boolean,format:string){
 const n=Number(value);if(!Number.isFinite(n)||n<0||n>2957000||(!date1904&&n>=60&&n<61))throw invalid();
 const base=date1904?Date.UTC(1904,0,1):Date.UTC(1899,11,n<60?31:30);
 const d=new Date(base+Math.round(n*86400000));if(!Number.isFinite(d.getTime()))throw invalid();
 const iso=d.toISOString(),hasDate=/[dy]/i.test(format),hasTime=/[hs]/i.test(format);
 return hasDate?(hasTime?iso.slice(0,23).replace("T"," "):iso.slice(0,10)):iso.slice(11,23);
}
// The generic reader remains single-sheet and merge-free. Linvix 1004 has two
// named sheets and merges only the seller and payment labels, never item values.
function linvixMerges(ws:Xml){
 const seen=new Map<number,string>();
 if(children(ws,"mergeCells").length>1)throw invalid();
 for(const entry of children(child(ws,"mergeCells"),"mergeCell")){
  const match=/^([JB])([1-9]\d*):([KM])\2$/.exec(entry.attrs.ref??"");
  if(!match||!["JK","BM"].includes(match[1]+match[3])||seen.has(+match[2]))throw invalid();
  seen.set(+match[2],match[1]);
 }
 return seen;
}
function readWorkbook(bytes:Uint8Array,layout:"single"|"linvix-1004"):string[][][]{
 try{
  const zip=entries(bytes),workbook=xml(zip.get("xl/workbook.xml")),rels=xml(zip.get("xl/_rels/workbook.xml.rels"));
  const sheets=children(child(workbook,"sheets"),"sheet");
  const names=layout==="linvix-1004"?["Vendas Detalhadas","Totalizadores"]:null;
  if(local(workbook)!=="workbook"||children(workbook,"sheets").length!==1||sheets.length!==(names?.length??1)||
    sheets.some((s,i)=>!["visible",undefined].includes(s.attrs.state)||(names&&names[i]!==s.attrs.name)))throw invalid();
  const relationships=children(rels,"Relationship");
  if(relationships.some(r=>r.attrs.TargetMode==="External"))throw invalid();
  const targets=sheets.map(s=>{
   const rel=relationships.filter(r=>r.attrs.Id===s.attrs["r:id"]);
   if(!s.attrs["r:id"]||rel.length!==1||!rel[0].attrs.Type?.endsWith("/worksheet"))throw invalid();
   const target=rel[0].attrs.Target?.replace(/^\/xl\//,"");
   if(!/^worksheets\/sheet[0-9]+\.xml$/.test(target??""))throw invalid();
   return target;
  });
  if(new Set(targets).size!==targets.length)throw invalid();
  const shared=zip.has("xl/sharedStrings.xml")?children(xml(zip.get("xl/sharedStrings.xml")),"si").map(rich):[];
  const styles=zip.has("xl/styles.xml")?xml(zip.get("xl/styles.xml")):undefined;
  const custom=new Map(children(child(styles,"numFmts"),"numFmt").map(x=>[x.attrs.numFmtId,x.attrs.formatCode]));
  const formats=children(child(styles,"cellXfs"),"xf").map(x=>x.attrs.numFmtId??"0");
  const date1904=["1","true"].includes(child(workbook,"workbookPr")?.attrs.date1904??"");
  let decodedChars=0;
  return targets.map((target,sheetIndex)=>{
  const ws=xml(zip.get("xl/"+target)),data=child(ws,"sheetData");
  const allowMerges=layout==="linvix-1004"&&sheetIndex===0;
  if(local(ws)!=="worksheet"||!data||children(ws,"sheetData").length!==1||(!allowMerges&&child(ws,"mergeCells")))throw invalid();
  const merges=allowMerges?linvixMerges(ws):undefined;
  const rows:string[][]=[];let last=0;
  for(const row of children(data,"row")){
   if(names&&["1","true"].includes(row.attrs.hidden))throw invalid();
   const index=Number(row.attrs.r);if(!Number.isInteger(index)||index<=last||index>MAX_SALES_ROWS+9)throw invalid();last=index;
   const values:string[]=[];let prior=0;
   for(const c of children(row,"c")){
    const ref=/^([A-Z]{1,3})([1-9][0-9]*)$/.exec(c.attrs.r??"");if(!ref||Number(ref[2])!==index||child(c,"f"))throw invalid();
    const col=[...ref[1]].reduce((n,v)=>n*26+v.charCodeAt(0)-64,0);
    if(col<=prior||col>MAX_SALES_COLS)throw invalid();prior=col;
    const t=c.attrs.t??"n",v=child(c,"v")?.value??"";let value=v;
    if(t==="s"){if(!/^\d+$/.test(v)||shared[Number(v)]===undefined)throw invalid();value=shared[Number(v)];}
    else if(t==="inlineStr"){const inline=child(c,"is");if(!inline)throw invalid();value=rich(inline);}
    else if(t==="n"&&v){
     if(!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(v)||!Number.isFinite(Number(v)))throw invalid();
     const style=c.attrs.s??"0";if(!/^\d+$/.test(style)||Number(style)>=Math.max(1,formats.length))throw invalid();
     const id=formats[Number(style)]??"0";
     const fmt=custom.get(id)?.replace(/"[^"]*"|\\.|\[[^\]]*\]/g,"")??({14:"d/m/y",15:"d-m-y",16:"d-m",17:"m-y",18:"h:mm",19:"h:mm:ss",20:"h:mm",21:"h:mm:ss",22:"d/m/y h:mm",45:"mm:ss",46:"h:mm:ss",47:"mm:ss"} as Record<string,string>)[id];
     if(fmt&&(/[dyhs]/i.test(fmt)))value=excelDate(v,date1904,fmt);
    }else if(!["n","str","b","d"].includes(t))throw invalid();
    decodedChars+=value.length;if(value.length>8192||decodedChars>MAX_EXPANDED)throw invalid();while(values.length<col-1)values.push("");values.push(value.trim());
   }
   const merge=merges?.get(index);
   if(merge==="J"&&(!/^\d{2}\/\d{2}\/\d{4}$/.test(values[4]??"")||values[10]))throw invalid();
   if(merge==="B"&&(values[0]!=="Pagamento:"||values.slice(2,13).some(Boolean)))throw invalid();
   merges?.delete(index);
   if(values.some(Boolean)){rows.push(values);if(rows.length>MAX_SALES_ROWS)throw invalid();}
  }
  if(merges?.size)throw invalid();
  // Fill omitted trailing blanks without silently dropping populated extra columns.
  const width=Math.max(0,...rows.map(r=>r.length));for(const row of rows)while(row.length<width)row.push("");
  return rows;
  });
 }catch{throw invalid();}
}
export function readSalesXlsxRows(bytes:Uint8Array):string[][]{
 return readWorkbook(bytes,"single")[0];
}
/** Internal to the Linvix adapter. Raw rows can contain personal data. */
export function readLinvixXlsxRows(bytes:Uint8Array){
 const [details,totals]=readWorkbook(bytes,"linvix-1004");
 return {details,totals};
}
export function diagnoseSalesXlsx(bytes:Uint8Array){
 return diagnoseSalesTables([{delimiter:"XLSX",rows:readSalesXlsxRows(bytes)}],"Excel (.xlsx)");
}
