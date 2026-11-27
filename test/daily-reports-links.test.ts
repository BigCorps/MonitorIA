import test from "node:test";
import assert from "node:assert/strict";
import {dueReportDate,reportHref,reportActionLinks,isReportDate} from "../src/daily-reports/links";
const org="12345678-1234-4234-8234-123456789abc";
test("daily schedule uses organization-local date and configured time",()=>{
 const config={timezone:"America/Sao_Paulo",sendAt:"08:00"};
 assert.equal(dueReportDate({...config,now:"2026-11-27T10:59:00Z"}),null);
 assert.equal(dueReportDate({...config,now:"2026-11-27T11:00:00Z"}),"2026-11-26");
 assert.equal(dueReportDate({...config,now:"2026-11-27T21:00:00Z"}),"2026-11-26");
 assert.equal(dueReportDate({...config,now:"2026-11-28T03:00:00Z"}),null);
 assert.equal(dueReportDate({...config,now:"2026-11-27T11:00:00Z",timezone:"invalid"}),null);
});
test("date is immutable and links retain filters",()=>{
 assert.equal(isReportDate("2026-02-29"),false);
 assert.equal(isReportDate("2028-02-29"),true);
 assert.throws(()=>reportHref(org,"ontem"));
 assert.throws(()=>reportHref("https://other.example","2026-11-26"));
 const url=new URL(reportHref(org,"2026-11-26"),"https://monitoria.cam");
 assert.equal(url.searchParams.get("date"),"2026-11-26");
 assert.equal(url.searchParams.get("org"),org);
 const links=reportActionLinks("2026-11-26",{cameraId:org,terminal:"A & B"});
 const ev=new URL(links.events,"https://monitoria.cam");
 assert.equal(ev.searchParams.get("from"),"2026-11-26");
 assert.equal(ev.searchParams.get("to"),"2026-11-26");
 assert.equal(ev.searchParams.get("pdv_terminal"),"A & B");
 assert.equal(new URL(links.search,"https://monitoria.cam").searchParams.get("camera"),org);
});
