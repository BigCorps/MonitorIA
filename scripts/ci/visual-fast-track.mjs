import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import postcss from "postcss";
import { isFastVisualPaths, visualKind } from "./visual-fast-scope.mjs";

const sha = /^[a-f0-9]{40}$/;
const marker = "MONITORIA_VISUAL_LITERAL";
const safeTextProps = new Set(["aria-label", "title", "alt", "className"]);
const textTags = new Set(["a","Link","div","span","p","h1","h2","h3","h4","h5","h6","strong","em","small","li","dt","dd","label","button","caption","th","td","legend","summary"]);
const attrTags = new Set([...textTags,"img","svg","path","section","header","footer","nav","main"]); 
function jsxParentTag(node,file) {
  const parent=node.parent;
  return ts.isJsxElement(parent) ? parent.openingElement.tagName.getText(file) : "";
}
function attrTag(node,file) {
  const tag=node.parent?.parent?.tagName;
  return tag ? tag.getText(file) : "";
}
const safeRoutes = new Set([
  "/", "/dashboard", "/dashboard/profile", "/dashboard/team", "/dashboard/media",
  "/dashboard/profile/mcp-connections", "/dashboard/cameras/connections",
  "/teste", "/recursos", "/como-funciona", "/artigos", "/ajuda", "/contato",
  "/seguranca-e-privacidade", "/privacidade", "/termos",
  "/integrations/monitoria-mcp", "https://claude.ai/directory/monitoria",
]);
const safeAttr = (name,value) => name === "className" ? safeText(value) && /^[a-zA-Z0-9_-]+(?:[ \t]+[a-zA-Z0-9_-]+)*$/.test(value) : safeText(value);
const safeHref = value => safeRoutes.has(value) || /^\/?#[a-z0-9-]+$/.test(value);
const safeText = value => typeof value === "string" && value.length <= 2000 &&
  !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);

function mask(source, edits) {
  let result = "", offset = 0;
  for (const e of edits.sort((a,b) => a.start-b.start)) {
    if (e.start < offset || e.end < e.start || e.end > source.length) throw Error("overlapping presentation spans");
    result += source.slice(offset,e.start) + e.value;
    offset = e.end;
  }
  return result + source.slice(offset);
}
function parse(source, path) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  if (file.parseDiagnostics.length) throw Error("invalid source");
  return file;
}
function propertyName(node) {
  return ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : null;
}
function linkMarkup(node, file) {
  if (!ts.isJsxElement(node) || (!ts.isJsxElement(node.parent) && !ts.isJsxFragment(node.parent))) return false;
  const tag = node.openingElement.tagName.getText(file);
  if (tag !== "a" && tag !== "Link") return false;
  if (!node.children.length || !node.children.every(n => ts.isJsxText(n) && safeText(n.getText(file)))) return false;
  let href = false;
  for (const attr of node.openingElement.attributes.properties) {
    if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) return false;
    const name = attr.name.text, value = attr.initializer;
    if (name === "href" && value && ts.isStringLiteral(value) && safeHref(value.text) && !href) { href = true; continue; }
    if (safeTextProps.has(name) && value && ts.isStringLiteral(value) && safeAttr(name,value.text)) continue;
    // Class references only: never arbitrary expressions, actions, handlers or spread props.
    if (name === "className" && value && ts.isJsxExpression(value) && value.expression &&
        ts.isPropertyAccessExpression(value.expression) && ts.isIdentifier(value.expression.expression) &&
        ["styles","playStoreStyles"].includes(value.expression.expression.text)) continue;
    return false;
  }
  return href;
}
function jsxFingerprint(source,path) {
  const file = parse(source,path), edits=[];
  const visit = node => {
    if (path === "src/components/landing/hero.tsx" && linkMarkup(node,file)) {
      // Only a standalone pure navigation link; retain every non-layout token.
      let start=node.getStart(file), end=node.end;
      const lineStart=source.lastIndexOf("\n",start-1)+1;
      const lineEnd=source.indexOf("\n",end);
      if (/^[ \t]*$/.test(source.slice(lineStart,start)) &&
          /^[ \t\r]*$/.test(source.slice(end,lineEnd < 0 ? source.length : lineEnd))) {
        edits.push({start:lineStart,end:lineEnd<0?source.length:lineEnd+1,value:""});
        return;
      }
    }
    if (ts.isJsxText(node) && textTags.has(jsxParentTag(node,file)) && node.getText(file).trim() && safeText(node.getText(file))) {
      edits.push({start:node.getFullStart(),end:node.end,value:marker});
      return;
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.initializer &&
        ts.isStringLiteral(node.initializer) &&
        ((attrTags.has(attrTag(node,file)) && safeTextProps.has(node.name.text) && safeAttr(node.name.text,node.initializer.text)) ||
          (["a","Link"].includes(attrTag(node,file)) && node.name.text === "href" && safeHref(node.initializer.text)) ||
          (attrTag(node,file)==="path" && node.name.text==="d" && /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]+$/.test(node.initializer.text)))) {
      edits.push({start:node.initializer.getStart(file),end:node.initializer.end,value:marker});
      return;
    }
    ts.forEachChild(node,visit);
  };
  visit(file);
  return mask(source,edits);
}
const optionalTab = new Map([["mcp-connections","/dashboard/profile/mcp-connections"],["media","/dashboard/media"]]);
function optionalNavigationItem(item,file) {
  const props=new Map();
  for (const p of item.properties) {
    if (!ts.isPropertyAssignment(p) || !propertyName(p.name) || props.has(propertyName(p.name))) return false;
    props.set(propertyName(p.name),p.initializer);
  }
  if (props.size < 4 || props.size > 5 || [...props.keys()].some(k=>!["id","label","href","exactPaths","activePrefixes"].includes(k))) return false;
  const id=props.get("id"), label=props.get("label"), href=props.get("href");
  if (!id || !label || !href || ![id,label,href].every(ts.isStringLiteral) ||
      !safeText(label.text) || optionalTab.get(id.text)!==href.text) return false;
  const exact=(n,value)=>n && ts.isArrayLiteralExpression(n) && n.elements.length===1 &&
    ts.isStringLiteral(n.elements[0]) && n.elements[0].text===value;
  return exact(props.get("exactPaths"),href.text) &&
    (!props.has("activePrefixes") || exact(props.get("activePrefixes"),href.text+"/"));
}
function navigationFingerprint(source,path) {
  // Static labels plus two explicitly recognized, non-privileged settings tabs.
  // All other routes, guards, conditions, permissions and dynamic additions use full CI.
  const file=parse(source,path), edits=[];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== "dashboardNavigationGroups" ||
          !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue;
      for (const group of declaration.initializer.properties) {
        if (!ts.isPropertyAssignment(group) || !ts.isObjectLiteralExpression(group.initializer)) continue;
        for (const prop of group.initializer.properties) {
          if (!ts.isPropertyAssignment(prop) || propertyName(prop.name) !== "items" ||
              !ts.isArrayLiteralExpression(prop.initializer)) continue;
          const ids = new Set();
          for (const item of prop.initializer.elements) {
            if (!ts.isObjectLiteralExpression(item)) continue;
            if (propertyName(group.name)==="settings") {
              const idProp=item.properties.find(p=>ts.isPropertyAssignment(p)&&propertyName(p.name)==="id");
              if (!idProp || !ts.isStringLiteral(idProp.initializer) || ids.has(idProp.initializer.text)) throw Error("ambiguous tab");
              ids.add(idProp.initializer.text);
            }
            if (propertyName(group.name)==="settings" && optionalNavigationItem(item,file)) {
              const start=source.lastIndexOf("\n",item.getStart(file)-1)+1;
              const next=source.indexOf("\n",item.end);
              if (/^[ \t]*$/.test(source.slice(start,item.getStart(file))) &&
                  next>=0 && /^,[ \t\r]*$/.test(source.slice(item.end,next))) {
                edits.push({start,end:next+1,value:""});
                continue;
              }
            }
            for (const label of item.properties) {
              if (ts.isPropertyAssignment(label) && propertyName(label.name) === "label" &&
                  ts.isStringLiteral(label.initializer) && safeText(label.initializer.text)) {
                edits.push({start:label.initializer.getStart(file),end:label.initializer.end,value:marker});
              }
            }
          }
        }
      }
    }
  }
  return mask(source,edits);
}
const visualProps = /^(?:color|background-color|border(?:-(?:top|right|bottom|left))?-(?:color|width|style)|border-radius|border-(?:top|bottom)-(?:left|right)-radius|font-(?:size|weight|family)|line-height|letter-spacing|text-align|text-decoration(?:-color|-line)?|(?:min-|max-)?(?:width|height)|margin(?:-(?:top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?|padding(?:-(?:top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end))?|gap|row-gap|column-gap|align-items|justify-content|grid-template-columns|flex-basis|flex-grow|flex-shrink)$/;
function safeCssValue(value) {
  // No external resources, escapes, strings, custom property definitions,
  // arbitrary functions, comments, executable syntax or changes to visibility.
  if (!value || value.length > 300 || !/^[a-zA-Z0-9#%.,()+\-\s/]+$/.test(value) ||
      /(?:url|image-set|expression|attr|javascript|https?|data\s*:)/i.test(value)) return false;
  return [...value.matchAll(/([a-zA-Z-]+)\s*\(/g)].every(m =>
    ["rgb","rgba","hsl","hsla","calc","min","max","clamp","repeat","minmax","var"].includes(m[1]));
}
function cssFingerprint(source) {
  const root=postcss.parse(source), edits=[];
  root.walkDecls(node => {
    if (!visualProps.test(node.prop) || !safeCssValue(node.value) || node.important ||
        node.parent?.type !== "rule" || /:global|:export|:import/.test(node.parent.selector)) return;
    const start=node.source.start.offset + node.prop.length + node.raws.between.length;
    if (source.slice(start,start+node.value.length) !== node.value) return;
    edits.push({start,end:start+node.value.length,value:marker});
  });
  return mask(source,edits);
}
export function isVisualContentChange(path, before, after) {
  if (typeof before !== "string" || typeof after !== "string" || before === after ||
      Math.max(before.length,after.length) > 200000 || before.includes("\0") || after.includes("\0") || before.includes(marker) || after.includes(marker)) return false;
  try {
    const kind=visualKind(path);
    const fingerprint=kind==="css" ? cssFingerprint : kind==="jsx" ? jsxFingerprint :
      kind==="navigation" ? navigationFingerprint : null;
    return Boolean(fingerprint && fingerprint(before,path) === fingerprint(after,path));
  } catch { return false; }
}
const git = (...args) => execFileSync("git",args,{encoding:"utf8",maxBuffer:8*1024*1024});
export function classifyVisualPR(base,head,integration) {
  if (![base,head,integration].every(s => sha.test(s)) || git("rev-parse","HEAD").trim() !== integration ||
      git("rev-parse","HEAD^1").trim() !== base || git("rev-parse","HEAD^2").trim() !== head ||
      git("rev-list","--parents","-n","1","HEAD").trim().split(" ").length !== 3 ||
      git("rev-parse","HEAD^{tree}").trim() !== git("rev-parse",head+"^{tree}").trim()) return false;
  const raw=git("diff","--raw","--no-renames","-z",base,integration,"--").split("\0");
  const stats=git("diff","--numstat","--no-renames","-z",base,integration,"--").split("\0").filter(Boolean);
  const files=stats.map(s=>{
    const [a,d,...path]=s.split("\t");
    return {filename:path.join("\t"),status:"modified",additions:/^\d+$/.test(a)?Number(a):NaN,deletions:/^\d+$/.test(d)?Number(d):NaN};
  });
  if (!isFastVisualPaths(files) || raw.length !== files.length*2+1) return false;
  const modes=new Set();
  for (let i=0;i<raw.length-1;i+=2) {
    if (!/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(raw[i])) return false;
    modes.add(raw[i+1]);
  }
  return files.every(f=>modes.has(f.filename) &&
    isVisualContentChange(f.filename,git("show",base+":"+f.filename),git("show",integration+":"+f.filename)));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  let visual=false;
  try {
    visual=classifyVisualPR(process.env.PR_BASE_SHA,process.env.PR_HEAD_SHA,process.env.GITHUB_SHA);
  } catch { /* Any unsupported or incomplete proof requires the full suite. */ }
  console.log("visual="+visual);
}
