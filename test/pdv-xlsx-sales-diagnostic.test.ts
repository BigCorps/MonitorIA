import test from "node:test";
import assert from "node:assert/strict";
import {deflateRawSync} from "node:zlib";
import {diagnoseSalesXlsx,readSalesXlsxRows} from "../src/pdv/xlsx-sales-diagnostic";

function crc(bytes:Buffer){let n=0xffffffff;for(const b of bytes){n^=b;for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;}
function zip(files:Record<string,string>){
 const local:Buffer[]=[],central:Buffer[]=[];let offset=0;
 for(const [path,body] of Object.entries(files)){
  const name=Buffer.from(path),data=Buffer.from(body),compressed=deflateRawSync(data),checksum=crc(data);
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(8,8);h.writeUInt32LE(checksum,14);h.writeUInt32LE(compressed.length,18);h.writeUInt32LE(data.length,22);h.writeUInt16LE(name.length,26);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(checksum,16);c.writeUInt32LE(compressed.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
  local.push(h,name,compressed);central.push(c,name);offset+=h.length+name.length+compressed.length;
 }
 const index=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(central.length/2,8);end.writeUInt16LE(central.length/2,10);end.writeUInt32LE(index.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,index,end]);
}
const inline=(ref:string,value:string)=>'<c r="'+ref+'" t="inlineStr"><is><t>'+value+'</t></is></c>';
const sample='<row r="1">'+["ID Venda","Data hora","Quantidade","Status","Produto"].map((v,i)=>inline(String.fromCharCode(65+i)+"1",v)).join("")+'</row><row r="2">'+inline("A2","0001")+'<c r="B2" s="1"><v>46372.5</v></c><c r="C2"><v>2</v></c>'+inline("D2","Pago")+inline("E2","Açúcar &amp; café")+'</row>';
function fixture(rows=sample,extra:Record<string,string>={}){
 return zip({"xl/workbook.xml":'<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Vendas" r:id="rId1"/></sheets></workbook>',
 "xl/_rels/workbook.xml.rels":'<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>',
 "xl/styles.xml":'<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs></styleSheet>',
 "xl/worksheets/sheet1.xml":'<worksheet><sheetData>'+rows+'</sheetData></worksheet>',...extra});
}
test("reads compressed Excel, dates, text identifiers and entities without exposing rows in diagnosis",()=>{
 const file=fixture(),rows=readSalesXlsxRows(file);assert.equal(rows[1][0],"0001");assert.match(rows[1][1],/^2026-\d\d-\d\d 12:00:00/);assert.equal(rows[1][4],"Açúcar & café");
 const report=diagnoseSalesXlsx(file);assert.equal(report.rows,1);assert.equal(report.columns,5);assert.deepEqual(report.blocking,[]);assert.ok(!JSON.stringify(report).includes("Açúcar"));
});
test("resolves shared strings and rejects missing indexes",()=>{
 const rows=sample.replace(inline("E2","Açúcar &amp; café"),'<c r="E2" t="s"><v>0</v></c>');
 const extra={"xl/sharedStrings.xml":'<sst><si><t>Produto &lt; X</t></si></sst>'};
 assert.equal(readSalesXlsxRows(fixture(rows,extra))[1][4],"Produto < X");
 assert.throws(()=>readSalesXlsxRows(fixture(rows.replace("<v>0</v>","<v>1</v>"),extra)));
});
test("rejects formulas, multiple worksheets, external relationships, malformed ZIP and XML",()=>{
 for(const file of [fixture(sample.replace("<v>2</v>","<f>1+1</f><v>2</v>")),fixture(sample,{"xl/workbook.xml":'<workbook><sheets><sheet/><sheet/></sheets></workbook>'}),fixture(sample,{"xl/_rels/workbook.xml.rels":'<Relationships><Relationship TargetMode="External"/></Relationships>'}),fixture(sample,{"xl/sharedStrings.xml":'<!DOCTYPE x [<!ENTITY a "test">]><sst/>'}),Buffer.from("not zip"),fixture().subarray(0,200)])assert.throws(()=>readSalesXlsxRows(file));
});
test("rejects ZIP expansion and duplicate or out-of-range cell references",()=>{
 assert.throws(()=>readSalesXlsxRows(fixture(sample,{"huge.xml":"a".repeat(8_000_001)})));
 assert.throws(()=>readSalesXlsxRows(fixture(sample.replace('r="E2"','r="C2"'))));
 assert.throws(()=>readSalesXlsxRows(fixture(sample.replace('r="E2"','r="ZZ2"'))));
});

import {prepareAuthorizedCsvImport,type CsvImportContext} from "../src/pdv/csv-daily-ingestion";
const scope={actorId:"actor",organizationId:"10000000-0000-4000-8000-000000000001",moduleId:"20000000-0000-4000-8000-000000000001"};
const ctx:CsvImportContext={...scope,provider:"csv",enabled:true,paused:false,approved:true,moduleRevision:1,
 grants:[{branchCode:"A",terminalId:"1",cameraId:"camera",zoneId:"zone",siteId:"site"}],
 profile:{version:1,revision:1,...scope,fileFormat:"xlsx",delimiter:";",encoding:"UTF-8",headerRow:1,
 headers:["ID Venda","Data hora","Quantidade","Status","Produto"],columns:{saleId:"ID Venda",closedAt:"Data hora",quantity:"Quantidade",status:"Status"},
 dateFormat:"ymd",localOffset:"-03:00",decimalSeparator:".",granularity:"sale",quantitySemantics:"net",cancellationQuantity:"verified-no-item-cancellations",
 statuses:[{value:"Pago",state:"paid"}],bindings:[{branchCode:"A",terminalId:"1"}]}};
test("approved XLSX profiles use the same receipt normalization, timestamp and grant boundary as CSV",()=>{
 const {batch}=prepareAuthorizedCsvImport(fixture(),scope,ctx);assert.equal(batch.receipts.length,1);
 const receipt=batch.receipts[0];assert.equal(receipt.sourceSaleId,"0001");assert.equal(receipt.candidate.receipt.registeredUnits,"2.000");
 assert.match(receipt.candidate.receipt.receivedAt!,/T15:00:00.000Z$/);assert.equal(receipt.binding.cameraId,"camera");
 const csv=new TextEncoder().encode("ID Venda;Data hora;Quantidade;Status;Produto\n0001;"+readSalesXlsxRows(fixture())[1][1]+";2;Pago;P");
 assert.throws(()=>prepareAuthorizedCsvImport(csv,scope,ctx));
 const legacy={...ctx,profile:{...ctx.profile,fileFormat:"csv" as const}};
 assert.equal(prepareAuthorizedCsvImport(csv,scope,legacy).batch.receipts[0].storageId,receipt.storageId);
 assert.throws(()=>prepareAuthorizedCsvImport(fixture(),scope,legacy));
 assert.throws(()=>prepareAuthorizedCsvImport(fixture(),scope,{...ctx,paused:true}));
});

test("multipart XLSX succeeds with ready approved profile and malformed XLSX never commits",async()=>{
 const {handleDailyFileUpload}=await import("../src/pdv/file-upload-boundary");
 const actorId="30000000-0000-4000-8000-000000000001", actor={actorId,organizationId:scope.organizationId,role:"admin"};
 const url="https://monitoria.example/api/integrations/sales-file-import";
 let committed=0;
 const deps={enabled:true,authenticate:async()=>actor,repository:()=>({
  loadAuthorizedContext:async()=>({...ctx,actorId,dailyUploadReady:true}),
  commitIfCurrent:async(batch:import("../src/pdv/csv-daily-ingestion").CsvImportBatch)=>{
   committed++;assert.equal(batch.receipts[0].candidate.receipt.registeredUnits,"2.000");
   return {inserted:1,duplicates:0,conflicts:0,blocked:0};
  }
 })};
 async function upload(bytes:Uint8Array){
  const form=new FormData();form.set("moduleId",scope.moduleId);form.set("file",new Blob([new Uint8Array(bytes)]),"sales.xlsx");
  const prepared=new Request(url,{method:"POST",body:form}),body=await prepared.arrayBuffer();
  return handleDailyFileUpload(new Request(url,{method:"POST",headers:{origin:new URL(url).origin,"content-type":prepared.headers.get("content-type")!,"content-length":String(body.byteLength)},body}),deps);
 }
 const res=await upload(fixture());assert.equal(res.status,200);assert.equal((await res.json()).inserted,1);
 assert.equal((await upload(new TextEncoder().encode("not xlsx"))).status,422);assert.equal(committed,1);
});

import {importAuthorizedDailyCsv,type OniiImportContext,type OniiSnapshotBatch} from "../src/pdv/csv-daily-ingestion";
test("Onii XLSX admission routes only to source staging, never generic paid receipts",async()=>{
 const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Cliente/Nome social","E-mail","Celular","Item","Cód. de Barras","Qtd","Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção"];
 const row=["2026-12-17 16:38:48.152","A","Sucesso","Loja A","PRIVATE_NAME","private@example.invalid","PRIVATE_PHONE","Produto","001","1","2.50","2.50","2.50","2.50","0","2.50","pix","0","",""];
 const xml=(values:string[],r:number)=>'<row r="'+r+'">'+values.map((v,i)=>inline(String.fromCharCode(65+i)+r,v)).join("")+'</row>';
 const bytes=fixture(xml(headers,1)+xml(row,2));
 const onii:OniiImportContext={...scope,provider:"csv",enabled:true,paused:false,approved:true,dailyUploadReady:true,moduleRevision:2,
 grants:[{branchCode:"A",terminalId:"1",cameraId:"10000000-0000-4000-8000-000000000003",zoneId:"10000000-0000-4000-8000-000000000004",siteId:"10000000-0000-4000-8000-000000000005"}],
 profile:{version:1,revision:1,sourceFormat:"onii_daily_v1",fileFormat:"xlsx",organizationId:scope.organizationId,moduleId:scope.moduleId,branchCode:"A",terminalId:"1",exportStore:"Loja A",headers}};
 let commits=0;
 const repo={loadAuthorizedContext:async()=>onii,commitIfCurrent:async()=>{throw Error("no_generic_receipt");},
  commitOniiSnapshotIfCurrent:async(batch:OniiSnapshotBatch)=>{commits++;assert.equal(batch.snapshot.transactions[0].paidCents,"250");assert.equal(batch.snapshot.transactions[0].paymentCompletionAt,null);assert.ok(!JSON.stringify(batch).match(/PRIVATE_|private@example/));return {inserted:0,duplicates:0,conflicts:0,blocked:1,missing:1};}};
 const result=await importAuthorizedDailyCsv(bytes,scope,repo);
 assert.equal(result.state,"review_required");assert.ok("missing" in result);assert.equal(result.missing,1);assert.equal(commits,1);
 await assert.rejects(importAuthorizedDailyCsv(bytes,{...scope,organizationId:"other"},repo),/not_authorized/);
 await assert.rejects(importAuthorizedDailyCsv(bytes,scope,{...repo,loadAuthorizedContext:async()=>({...onii,dailyUploadReady:false})}),/not_authorized/);
 assert.equal(commits,1);
});
