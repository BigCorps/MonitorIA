import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isFastVisualPaths } from "../scripts/ci/visual-fast-scope.mjs";
import { isVisualContentChange } from "../scripts/ci/visual-fast-track.mjs";

const hero="src/components/landing/hero.tsx";
const css="src/components/landing/landing.module.css";
const nav="app/dashboard/dashboard-navigation.ts";
const entry=(filename=hero, additions=1, deletions=1)=>({filename,status:"modified",additions,deletions});
test("fast scope is small, explicit and excludes critical and changed test files",()=>{
  assert.ok(isFastVisualPaths([entry(),entry(css)]));
  for (const path of ["app/api/foo/route.ts","supabase/migrations/m.sql","src/lib/managed-billing.ts","package-lock.json",
    "scripts/ci/visual-fast-track.mjs",".github/workflows/validate-web.yml","test/landing-sales-conversion.test.ts",
    "app/dashboard/profile/security-settings.tsx","app/dashboard/events/[eventId]/event-media.tsx","app/layout.tsx"]) {
    assert.equal(isFastVisualPaths([entry(),entry(path)]),false,path);
  }
  for (const files of [[],[entry(),entry()],[entry(hero,121,0)],[entry(hero,0,0)],[entry(hero,NaN,1)],
    [{...entry(),status:"added"}],[{...entry(),status:"renamed"}]]) assert.equal(isFastVisualPaths(files),false);
});
test("only text, reviewed static links and icons enter the JSX lane",()=>{
  const content=(child:string)=>"const x = <div>\n"+child+"\n</div>;\n";
  assert.ok(isVisualContentChange(hero,content("  <p>Antes</p>"),content("  <p>Depois</p>")));
  assert.ok(isVisualContentChange(hero,content('  <Link href="/dashboard">Entrar</Link>'),"const x = <div>\n</div>;\n"));
  assert.ok(isVisualContentChange(hero,content('  <a href="/dashboard">Entrar</a>'),content('  <a href="/dashboard/profile">Entrar</a>')));
  assert.ok(isVisualContentChange(hero,'const x=<svg><path d="M1 2L3 4Z"/></svg>;','const x=<svg><path d="M2 3L4 5Z"/></svg>;'));
  for (const [before,after] of [
    ['const x=<p>Texto</p>;','const x=<p>{fetch("/api/secret")}</p>;'],
    ['const x=<a href="/dashboard">Entrar</a>;','const x=<a href="https://evil.example">Entrar</a>;'],
    ['const x=<a href="/dashboard">Entrar</a>;','const x=<a href={secret}>Entrar</a>;'],
    ['const x=<p>Texto</p>;','// @ts-nocheck\nconst x=<p>Texto novo</p>;'],
    ['const x=<script>old()</script>;','const x=<script>newCode()</script>;'],
    ['const x=<Widget title="authorized"/>;','const x=<Widget title="admin"/>;'],
    ['const x=<button>Ok</button>;','const x=<button onClick={destroy}>Ok</button>;'],
    ['const x=<div className="card"/>;','const x=<div className="bg-[url(https://evil.example)]"/>;'],
    ['const x=<p>Texto</p>;','const x=<p dangerouslySetInnerHTML={{__html:secret}}/>;'],
    [content("  <Link href=\"/dashboard\">Entrar</Link>"),content('  <Link href="/dashboard" onClick={destroy}>Entrar</Link>')],
    [content("  <p>Texto</p>"),content("  <p>MONITORIA_VISUAL_LITERAL</p>")],
    ['const x=<p>Texto</p>;','const y=<p>Texto</p>;']
  ]) assert.equal(isVisualContentChange(hero,before,after),false,after);
});
test("CSS only masks existing local presentation values, never external URLs, new rules or visibility",()=>{
  assert.ok(isVisualContentChange(css,".card {color:red; padding:4px;}",".card {color:#fff; padding:8px;}"));
  assert.ok(isVisualContentChange(css,".card {width:calc(100% - 4px);}",".card {width:calc(100% - 8px);}"));
  for (const [before,after] of [
    [".card {color:red;}",".card {color:blue; display:none;}"],
    [".card {color:red;}",".card {color:url(https://evil.example); }"],
    [".card {color:red;}",".card {color:red;} @import 'https://evil.example';"],
    [".card {display:flex;}",".card {display:none;}"],
    [".card {color:red;}",":global(body) {color:blue;}"],
    [":global(body) {color:red;}",":global(body) {color:blue;}"],
    [".card {color:red;}",".card {color:blue!important;}"],
    [".card {color:red;}",".card {color:blue; background-image:url(x);}"],
    [".card {color:red;}",".other {color:blue;}"]
  ]) assert.equal(isVisualContentChange(css,before,after),false,after);
});
test("navigation allows literal labels and only known static settings tabs",()=>{
  const make=(entry:string)=>`export const dashboardNavigationGroups = { settings: {items: [
      {id:"company",label:"Perfil",href:"/dashboard/profile"},
${entry}    ]} };\n`;
  const tab='      { id:"mcp-connections", label:"Conexões", href:"/dashboard/profile/mcp-connections", exactPaths:["/dashboard/profile/mcp-connections"] },\n';
  assert.ok(isVisualContentChange(nav,make(""),make(tab)));
  assert.ok(isVisualContentChange(nav,make(""),make("").replace('"Perfil"','"Perfil e empresa"')));
  assert.equal(isVisualContentChange(nav,make(""),make(tab.replace("/dashboard/profile/mcp-connections","/api/admin"))),false);
  assert.equal(isVisualContentChange(nav,make(""),make(tab+tab)),false);
  assert.equal(isVisualContentChange(nav,make(""),make("").replace("href:\"/dashboard/profile\"","href:\"/dashboard/billing\"")),false);
});
test("real Git integration requires regular modified files, exact tree and base/head",t=>{
  const dir=mkdtempSync(join(tmpdir(),"monitoria-visual-git-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync("git",args,{cwd:dir,encoding:"utf8"}).trim();
  git("init","-q","-b","main");git("config","user.name","CI");git("config","user.email","ci@example.test");
  git("config","commit.gpgsign","false");
  mkdirSync(join(dir,hero,".."),{recursive:true});
  writeFileSync(join(dir,hero),"const x=<p>Antes</p>;\n");
  git("add",".");git("commit","-qm","base");const base=git("rev-parse","HEAD");
  git("checkout","-qb","visual");
  writeFileSync(join(dir,hero),"const x=<p>Depois</p>;\n");
  git("commit","-qam","visual");const head=git("rev-parse","HEAD");
  git("checkout","-q","main");git("merge","--no-ff","-qm","integration","visual");
  const integration=git("rev-parse","HEAD");
  const script=fileURLToPath(new URL("../scripts/ci/visual-fast-track.mjs",import.meta.url));
  const classify=(b=base,h=head,i=integration)=>execFileSync(process.execPath,[script],{cwd:dir,encoding:"utf8",
    env:{...process.env,PR_BASE_SHA:b,PR_HEAD_SHA:h,GITHUB_SHA:i}}).trim();
  assert.equal(classify(),"visual=true");
  assert.equal(classify(head,head,integration),"visual=false");
  git("checkout","-q","visual");chmodSync(join(dir,hero),0o755);git("update-index","--chmod=+x",hero);
  git("commit","-qm","mode");const mode=git("rev-parse","HEAD");
  git("checkout","-q","main");git("reset","--hard",base);git("merge","--no-ff","-qm","integration mode","visual");
  assert.equal(classify(base,mode,git("rev-parse","HEAD")),"visual=false");
});
